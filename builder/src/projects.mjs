// Builder project + conversation management (offline prep).
// Store interface: { get(path), set(path,data), delete(path), list(coll) }
// Paths: builder/projects/{id}, .../conversations/{id}, builder/profiles/{uid}
import { requireProjectAccess } from './isolation.mjs';
import { HttpError, redactSecrets } from './security.mjs';

export const SENSITIVE_OPS = ['repo.write', 'file.delete', 'migration.destructive',
  'deploy.production', 'secret.change', 'auth.change', 'external.modify'];
const id = () => [...crypto.getRandomValues(new Uint8Array(12))]
  .map((b) => b.toString(16).padStart(2, '0')).join('');

export function memoryDocStore() {
  const docs = new Map();
  return { docs,
    async get(p) { return docs.has(p) ? structuredClone(docs.get(p)) : null; },
    async set(p, d) { docs.set(p, structuredClone(d)); },
    async delete(p) { docs.delete(p); },
    async list(coll) { return [...docs.entries()]
      .filter(([p]) => p.startsWith(coll + '/') && !p.slice(coll.length + 1).includes('/'))
      .map(([p, d]) => ({ id: p.split('/').pop(), data: structuredClone(d) })); } };
}
export function restDocStore(rest) {
  return {
    async get(p) { const s = await rest.getDoc(p); return s.exists ? s.data() : null; },
    set: (p, d) => rest.setDoc(p, d), delete: (p) => rest.deleteDoc(p),
    list: (c) => rest.listDocs(c) };
}

export async function createProject(store, auth, { name, mode = 'learn', techStack = [], requirements = '', files } = {}) {
  if (!name || typeof name !== 'string' || name.length > 120)
    throw new HttpError('project/bad-name', 'Project name required (max 120 chars)');
  if (!['learn', 'pro'].includes(mode)) throw new HttpError('project/bad-mode', 'mode must be learn|pro');
  const project = { id: id(), ownerUid: auth.uid, name: redactSecrets(name), mode,
    techStack: (techStack || []).slice(0, 20).map(String),
    requirements: redactSecrets(String(requirements)).slice(0, 8000),
    shares: [], files: sanitizeProjectFiles(files), createdAt: Date.now(), updatedAt: Date.now() };
  await store.set(`builder/projects/${project.id}`, project);
  return project;
}
export async function listProjects(store, auth) {
  const all = await store.list('builder/projects');
  return all.map((d) => d.data).filter((p) =>
    p.ownerUid === auth.uid || (p.shares || []).some((s) => s.uid === auth.uid));
}
export async function getProject(store, auth, projectId) {
  const p = await store.get(`builder/projects/${projectId}`);
  if (!p) throw new HttpError('project/not-found', 'Project not found', 404);
  requireProjectAccess(auth, p); return p;
}
export async function updateProject(store, auth, projectId, patch = {}) {
  const p = await getProject(store, auth, projectId);
  requireProjectAccess(auth, p, { write: true });
  const allowed = ['name', 'mode', 'techStack', 'requirements'];
  for (const k of allowed) if (patch[k] !== undefined)
    p[k] = typeof patch[k] === 'string' ? redactSecrets(patch[k]) : patch[k];
  if (patch.files !== undefined) p.files = sanitizeProjectFiles(patch.files);
  if (patch.mode && !['learn', 'pro'].includes(patch.mode))
    throw new HttpError('project/bad-mode', 'mode must be learn|pro');
  p.updatedAt = Date.now();
  await store.set(`builder/projects/${projectId}`, p); return p;
}
export async function deleteProject(store, auth, projectId, { approval } = {}) {
  const p = await getProject(store, auth, projectId);
  if (p.ownerUid !== auth.uid) throw new HttpError('project/owner-only', 'Owner only', 403);
  requireApproval(approval, 'file.delete');
  for (const c of await store.list(`builder/projects/${projectId}/conversations`))
    await store.delete(`builder/projects/${projectId}/conversations/${c.id}`);
  await store.delete(`builder/projects/${projectId}`);
  return { deleted: projectId };
}
export function requireApproval(approval, op) {
  if (!SENSITIVE_OPS.includes(op)) return true;
  if (!approval || approval.op !== op || approval.approved !== true || !approval.approvedBy)
    throw new HttpError('approval/required', `Explicit approval required for ${op}`, 403);
  return true;
}
export async function createConversation(store, auth, projectId, { title = 'New conversation', agent = 'orchestrator' } = {}) {
  await getProject(store, auth, projectId);
  const conv = { id: id(), projectId, title: String(title).slice(0, 120), agent,
    messages: [], createdAt: Date.now(), updatedAt: Date.now() };
  await store.set(`builder/projects/${projectId}/conversations/${conv.id}`, conv);
  return conv;
}
export async function appendMessage(store, auth, projectId, convId, { role, content, agent = null }) {
  await getProject(store, auth, projectId);
  const path = `builder/projects/${projectId}/conversations/${convId}`;
  const conv = await store.get(path);
  if (!conv) throw new HttpError('conversation/not-found', 'Conversation not found', 404);
  if (!['user', 'assistant', 'system'].includes(role))
    throw new HttpError('conversation/bad-role', 'Bad role');
  conv.messages.push({ role, content: redactSecrets(String(content)).slice(0, 16000),
    agent, at: Date.now() });
  conv.messages = conv.messages.slice(-200); conv.updatedAt = Date.now();
  await store.set(path, conv); return conv;
}
export async function listConversations(store, auth, projectId) {
  await getProject(store, auth, projectId);
  return (await store.list(`builder/projects/${projectId}/conversations`)).map((d) => d.data);
}

// --- Project context / file inspection (ownership-checked) ---
// Files are stored on the project doc as {path, content?, summary?, language?}.
// Inspection never returns secrets (redacted) and caps sizes; paths may not
// traverse outside the project.
export function sanitizeProjectFiles(files) {
  if (files === undefined || files === null) return [];
  if (!Array.isArray(files) || files.length > 50)
    throw new HttpError('project/bad-files', 'files must be an array of at most 50 entries');
  return files.map((f) => {
    const path = String(f?.path || '');
    if (!path || path.length > 300 || path.startsWith('/') || path.split('/').includes('..'))
      throw new HttpError('project/bad-file-path', `Invalid file path: ${path.slice(0, 80)}`);
    return {
      path,
      ...(f.language ? { language: String(f.language).slice(0, 40) } : {}),
      ...(f.summary ? { summary: redactSecrets(String(f.summary)).slice(0, 1000) } : {}),
      ...(f.content !== undefined
        ? { content: redactSecrets(String(f.content)).slice(0, 20000) } : {}),
    };
  });
}

export async function getProjectContext(store, auth, projectId) {
  const p = await getProject(store, auth, projectId); // 404 if not owner/share
  return {
    projectId: p.id, projectName: p.name, mode: p.mode,
    techStack: p.techStack || [], requirements: p.requirements || '',
    fileSummaries: (p.files || []).map((f) => ({
      path: f.path, ...(f.language ? { language: f.language } : {}),
      summary: f.summary || null,
      size: typeof f.content === 'string' ? f.content.length : null })),
  };
}

export async function listProjectFiles(store, auth, projectId) {
  const p = await getProject(store, auth, projectId);
  return (p.files || []).map((f) => ({
    path: f.path, ...(f.language ? { language: f.language } : {}),
    summary: f.summary || null,
    size: typeof f.content === 'string' ? f.content.length : null }));
}

export async function inspectProjectFile(store, auth, projectId, path) {
  const p = await getProject(store, auth, projectId);
  const f = (p.files || []).find((x) => x.path === path);
  if (!f) throw new HttpError('project/file-not-found', 'File not found', 404);
  return { path: f.path, ...(f.language ? { language: f.language } : {}),
    summary: f.summary || null,
    content: typeof f.content === 'string'
      ? redactSecrets(f.content).slice(0, 20000) : null };
}
