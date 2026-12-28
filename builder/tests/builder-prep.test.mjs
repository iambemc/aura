import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyIdToken } from '../src/auth.mjs';
import { createInvitation, redeemInvitation, revokeInvitation,
  revokeEntitlement, requireBuilder, memoryStore, ROLES } from '../src/invitations.mjs';
import { sanitizeBuilderContext, sanitizeCompanionContext,
  requireProjectAccess, appendAudit, verifyAuditChain } from '../src/isolation.mjs';
import { makeHandler } from '../builder-worker.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const b64url = (buf) => Buffer.from(buf).toString('base64url');

// --- Test RSA key + JWT signer (mock Firebase) ---
const { publicKey, privateKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: 'SHA-256' },
  true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', publicKey);
jwk.kid = 'test-kid'; jwk.alg = 'RS256'; jwk.use = 'sig';
const JWKS = { keys: [jwk] };
const PROJECT = 'aura-test-project';
async function signToken(overrides = {}, headerOverrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: 'test-kid', typ: 'JWT', ...headerOverrides };
  const payload = { iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT,
    sub: 'user-1', user_id: 'user-1', iat: now - 10, auth_time: now - 10, exp: now + 3600,
    firebase: { sign_in_provider: 'password' }, ...overrides };
  if (overrides.sub && !overrides.user_id) payload.user_id = overrides.sub;
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(data));
  return `${data}.${b64url(sig)}`;
}

// AUTH VALIDATION
test('auth: valid token verifies', async () => {
  const a = await verifyIdToken(await signToken(), { projectId: PROJECT, jwks: JWKS });
  assert.equal(a.uid, 'user-1'); assert.equal(a.isAnonymous, false);
});
test('auth: anonymous provider detected', async () => {
  const a = await verifyIdToken(await signToken({ firebase: { sign_in_provider: 'anonymous' } }),
    { projectId: PROJECT, jwks: JWKS });
  assert.equal(a.isAnonymous, true);
});
test('auth: expired rejected', async () => {
  const now = Math.floor(Date.now() / 1000);
  await assert.rejects(verifyIdToken(await signToken({ exp: now - 7200 }), { projectId: PROJECT, jwks: JWKS }), /expired/);
});
test('auth: wrong audience rejected', async () => {
  await assert.rejects(verifyIdToken(await signToken({ aud: 'other' }), { projectId: PROJECT, jwks: JWKS }), /audience/);
});
test('auth: wrong issuer rejected', async () => {
  await assert.rejects(verifyIdToken(await signToken({ iss: 'https://evil.example' }), { projectId: PROJECT, jwks: JWKS }), /issuer/);
});
test('auth: tampered payload rejected', async () => {
  const t = await signToken(); const p = t.split('.');
  p[1] = b64url(JSON.stringify({ sub: 'attacker' }));
  await assert.rejects(verifyIdToken(p.join('.'), { projectId: PROJECT, jwks: JWKS }), /Signature/);
});
test('auth: alg none rejected', async () => {
  await assert.rejects(verifyIdToken(await signToken({}, { alg: 'none' }), { projectId: PROJECT, jwks: JWKS }), /not allowed/);
});
test('auth: missing/malformed rejected', async () => {
  await assert.rejects(verifyIdToken(null, { projectId: PROJECT, jwks: JWKS }));
  await assert.rejects(verifyIdToken('a.b', { projectId: PROJECT, jwks: JWKS }));
});

// INVITATIONS
test('invite: redeem grants BUILDER_MEMBER, token stored hashed only', async () => {
  const s = memoryStore();
  const { token, record } = await createInvitation(s, { createdBy: 'owner' });
  assert.ok(!JSON.stringify([...s.invites.values()]).includes(token));
  const ent = await redeemInvitation(s, token, { uid: 'u2' });
  assert.equal(ent.role, ROLES.BUILDER_MEMBER);
  assert.equal(record.status, 'pending'); // returned snapshot; store updated
});
test('invite: reuse rejected', async () => {
  const s = memoryStore(); const { token } = await createInvitation(s, { createdBy: 'o' });
  await redeemInvitation(s, token, { uid: 'u2' });
  await assert.rejects(redeemInvitation(s, token, { uid: 'u3' }), /already used/);
});
test('invite: expired rejected', async () => {
  const s = memoryStore();
  const { token } = await createInvitation(s, { createdBy: 'o', ttlMs: 1000, now: 0 });
  await assert.rejects(redeemInvitation(s, token, { uid: 'u2', now: 2000 }), /expired/);
});
test('invite: revoked rejected', async () => {
  const s = memoryStore(); const { token, record } = await createInvitation(s, { createdBy: 'o' });
  await revokeInvitation(s, record.tokenHash);
  await assert.rejects(redeemInvitation(s, token, { uid: 'u2' }), /revoked/);
});
test('invite: anonymous cannot redeem; garbage rejected', async () => {
  const s = memoryStore(); const { token } = await createInvitation(s, { createdBy: 'o' });
  await assert.rejects(redeemInvitation(s, token, { uid: 'g', isAnonymous: true }), /Guests/);
  await assert.rejects(redeemInvitation(s, 'x'.repeat(40), { uid: 'u2' }), /Invalid/);
});
test('entitlement: revoked access denied by requireBuilder', async () => {
  const s = memoryStore(); const { token } = await createInvitation(s, { createdBy: 'o' });
  await redeemInvitation(s, token, { uid: 'u2' });
  await requireBuilder(s, { uid: 'u2', isAnonymous: false });
  await revokeEntitlement(s, 'u2');
  await assert.rejects(requireBuilder(s, { uid: 'u2', isAnonymous: false }), /invitation-only/);
});
test('entitlement: companion-only + anonymous denied', async () => {
  const s = memoryStore();
  await assert.rejects(requireBuilder(s, { uid: 'nobody', isAnonymous: false }), /invitation-only/);
  await assert.rejects(requireBuilder(s, { uid: 'g', isAnonymous: true }), /real account/);
  await assert.rejects(requireBuilder(s, null), /Sign-in/);
});

// WORKER GATE (logic-level, injected store/JWKS)
test('worker: unauthorized Builder ping 403, entitled 200, no-token 401', async () => {
  const s = memoryStore();
  const handler = makeHandler({ store: s, projectId: PROJECT, jwksProvider: async () => JWKS });
  const req = (tok) => new Request('https://builder.example/builder/ping',
    { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
  assert.equal((await handler(req(null))).status, 401);
  assert.equal((await handler(req(await signToken({ sub: 'companion-only' })))).status, 403);
  const { token } = await createInvitation(s, { createdBy: 'o' });
  await redeemInvitation(s, token, { uid: 'member-1' });
  const ok = await handler(req(await signToken({ sub: 'member-1' })));
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).role, 'BUILDER_MEMBER');
});
test('worker: chat stub gated + rejects companion context', async () => {
  const s = memoryStore();
  const { token } = await createInvitation(s, { createdBy: 'o' });
  await redeemInvitation(s, token, { uid: 'member-1' });
  const handler = makeHandler({ store: s, projectId: PROJECT, jwksProvider: async () => JWKS });
  const tok = await signToken({ sub: 'member-1' });
  const mk = (context) => new Request('https://builder.example/builder/chat', { method: 'POST',
    headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'hi', context }) });
  assert.equal((await handler(mk({ projectId: 'p1' }))).status, 501);
  assert.equal((await handler(mk({ memoryProfile: { lovedOneName: 'X' } }))).status, 400);
});

// ISOLATION + PROJECT ACCESS
test('isolation: builder context rejects companion fields, allowlists rest', () => {
  assert.throws(() => sanitizeBuilderContext({ memoryLogTitles: ['a'] }), /must not contain/);
  assert.deepEqual(sanitizeBuilderContext({ projectId: 'p', evil: 1 }), { projectId: 'p' });
});
test('isolation: companion context rejects builder fields', () => {
  assert.throws(() => sanitizeCompanionContext({ projectFiles: [] }), /must not contain/);
  assert.deepEqual(sanitizeCompanionContext({ moodCheckIn: { mood: 'low' }, x: 1 }),
    { moodCheckIn: { mood: 'low' } });
});
test('project: cross-user denied, owner + shares honored', () => {
  const proj = { ownerUid: 'a', shares: [{ uid: 'b', role: 'viewer' }] };
  assert.throws(() => requireProjectAccess({ uid: 'c' }, proj), /not yours/);
  assert.equal(requireProjectAccess({ uid: 'a' }, proj, { write: true }), true);
  assert.equal(requireProjectAccess({ uid: 'b' }, proj), true);
  assert.throws(() => requireProjectAccess({ uid: 'b' }, proj, { write: true }), /Read-only/);
});

// AUDIT INTEGRITY
test('audit: hash chain verifies, tamper detected', async () => {
  const chain = [];
  await appendAudit(chain, { actor: 'owner', action: 'invite.create', target: 'invite:abc', result: 'ok' });
  await appendAudit(chain, { actor: 'u2', action: 'invite.redeem', target: 'entitlement:u2', result: 'ok' });
  assert.equal((await verifyAuditChain(chain)).ok, true);
  chain[0].result = 'forged';
  assert.equal((await verifyAuditChain(chain)).ok, false);
});

// SECRET EXPOSURE + PROMPT SEPARATION (grep-level)
function allFiles(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? allFiles(p) : [p];
  });
}
test('secrets: no key-shaped strings in builder-prep sources', () => {
  const patterns = [/AIza[0-9A-Za-z_-]{20,}/, /sk-[0-9A-Za-z]{20,}/,
    /-----BEGIN (RSA )?PRIVATE KEY-----/, /GEMINI_API_KEY\s*=\s*['"][^'"]+['"]/];
  for (const f of allFiles(ROOT).filter((f) => !f.includes('/tests/'))) {
    const text = readFileSync(f, 'utf8');
    for (const re of patterns) assert.ok(!re.test(text), `${f} matches ${re}`);
  }
});
test('separation: builder worker/prompt contain no companion prompt or grief-memory access', () => {
  const worker = readFileSync(join(ROOT, 'builder-worker.js'), 'utf8');
  const prompt = readFileSync(join(ROOT, 'src/builder-prompt.mjs'), 'utf8');
  assert.ok(!worker.includes('SYSTEM_PROMPT +') && !worker.includes('memoryProfile'));
  assert.ok(!prompt.includes('Witness, do not fix'));
  assert.ok(prompt.includes('no access to grief memories'));
});
