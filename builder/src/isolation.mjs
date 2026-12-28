// Context isolation + project access + audit hash chain (offline-prepared).
// Companion grief context must NEVER enter Builder model context, and
// Builder project context must NEVER enter Companion. Allowlist, not denylist.

const BUILDER_CONTEXT_FIELDS = ['projectId', 'projectName', 'mode', 'techStack', 'requirements', 'fileSummaries', 'preferences'];
const COMPANION_CONTEXT_FIELDS = ['memoryProfile', 'memoryLogTitles', 'moodCheckIn'];
const COMPANION_ONLY_KEYS = ['memoryProfile', 'memoryLogTitles', 'memoryLog', 'moodCheckIn', 'lovedOneName', 'journalEntries', 'grief'];
const BUILDER_ONLY_KEYS = ['projectId', 'projectFiles', 'repository', 'agentRuns', 'codebase'];

function pickAllowlisted(input, allowed, forbidden, label) {
  if (!input || typeof input !== 'object') return {};
  for (const k of Object.keys(input)) {
    if (forbidden.includes(k)) {
      const e = new Error(`${label} context must not contain ${k}`);
      e.code = 'isolation/cross-context'; e.status = 400; throw e;
    }
  }
  const out = {};
  for (const k of allowed) if (input[k] !== undefined) out[k] = input[k];
  return out;
}
export const sanitizeBuilderContext = (c) => pickAllowlisted(c, BUILDER_CONTEXT_FIELDS, COMPANION_ONLY_KEYS, 'Builder');
export const sanitizeCompanionContext = (c) => pickAllowlisted(c, COMPANION_CONTEXT_FIELDS, BUILDER_ONLY_KEYS, 'Companion');

// Cross-user / cross-project access: owner-only unless explicit share role.
export function canAccessProject(auth, project) {
  if (!auth?.uid || !project) return false;
  if (project.ownerUid === auth.uid) return true;
  const share = (project.shares || []).find((s) => s.uid === auth.uid);
  return !!share && ['viewer', 'editor'].includes(share.role);
}
export function requireProjectAccess(auth, project, { write = false } = {}) {
  if (!canAccessProject(auth, project)) {
    const e = new Error('Project not found or not yours'); e.code = 'project/forbidden'; e.status = 404; throw e;
  }
  if (write && project.ownerUid !== auth.uid &&
      !(project.shares || []).some((s) => s.uid === auth.uid && s.role === 'editor')) {
    const e = new Error('Read-only share'); e.code = 'project/read-only'; e.status = 403; throw e;
  }
  return true;
}

// Audit log hash chain: each record commits to previous hash.
// Records: actor, action, target, timestamp, result — never private content/secrets.
async function sha256Hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const FORBIDDEN_AUDIT_KEYS = ['message', 'content', 'memory', 'secret', 'token', 'password', 'apiKey', 'journal'];
export async function appendAudit(chain, { actor, action, target, result, approvalRef = null, timestamp = Date.now() }) {
  for (const k of FORBIDDEN_AUDIT_KEYS) {
    // structural guard: audit entries are built only from named fields above
    if ([actor, action, target].some((v) => typeof v === 'string' && v.toLowerCase().includes(k + ':')))
      throw new Error('Audit field looks like private content');
  }
  const prevHash = chain.length ? chain[chain.length - 1].hash : 'GENESIS';
  const entry = { actor, action, target, result, approvalRef, timestamp, prevHash };
  entry.hash = await sha256Hex(JSON.stringify(entry));
  chain.push(entry);
  return entry;
}
export async function verifyAuditChain(chain) {
  let prev = 'GENESIS';
  for (const entry of chain) {
    if (entry.prevHash !== prev) return { ok: false, at: entry.timestamp, reason: 'prevHash mismatch' };
    const { hash, ...rest } = entry;
    if (await sha256Hex(JSON.stringify(rest)) !== hash) return { ok: false, at: entry.timestamp, reason: 'hash mismatch (tampered)' };
    prev = hash;
  }
  return { ok: true, length: chain.length };
}

// Serialized audit append. CONCURRENCY FINDING (second review):
// appendAudit alone forks the chain under concurrent calls — two
// appends read the same prevHash before either pushes (hash await).
// Production must serialize: single-writer queue here, or Firestore
// transaction on a head-pointer doc. Privileged services (Admin SDK /
// console) bypass rules and CAN rewrite history + recompute hashes;
// the chain is tamper-EVIDENT vs outsiders, not tamper-PROOF vs
// insiders. Mitigation: periodic external anchoring of head hash.
export function makeAuditQueue(chain) {
  let tail = Promise.resolve();
  return (entry) => {
    const run = tail.then(() => appendAudit(chain, entry));
    tail = run.catch(() => {});
    return run;
  };
}
