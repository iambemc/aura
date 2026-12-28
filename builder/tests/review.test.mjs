// Second-review tests: auth_time, kid refresh, transactional redeem,
// stale claims, audit concurrency, AUTH_MODE log hygiene, fail-closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyIdToken, verifyIdTokenWithRefresh } from '../src/auth.mjs';
import { createInvitation, memoryStore, hashToken } from '../src/invitations.mjs';
import { redeemInvitationTransactional, requireBuilderCurrent } from '../src/firestore-store.mjs';
import { appendAudit, verifyAuditChain, makeAuditQueue } from '../src/isolation.mjs';
import { companionAuthGate } from '../companion-worker-auth-patch.js';
import { makeHandler } from '../builder-worker.js';

const b64url = (b) => Buffer.from(b).toString('base64url');
const { publicKey, privateKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: 'SHA-256' }, true, ['sign','verify']);
const jwk = await crypto.subtle.exportKey('jwk', publicKey);
jwk.kid = 'test-kid'; const JWKS = { keys: [jwk] }; const PROJECT = 'aura-test-project';
async function sign(over = {}) {
  const now = Math.floor(Date.now()/1000);
  const h = { alg: 'RS256', kid: 'test-kid', typ: 'JWT' };
  const p = { iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: 'user-1',
    user_id: 'user-1', iat: now-10, auth_time: now-10, exp: now+3600,
    firebase: { sign_in_provider: 'password' }, ...over };
  const d = `${b64url(JSON.stringify(h))}.${b64url(JSON.stringify(p))}`;
  return `${d}.${b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(d)))}`;
}

test('auth: missing auth_time rejected (Firebase spec)', async () => {
  const now = Math.floor(Date.now()/1000);
  await assert.rejects(verifyIdToken(await sign({ auth_time: undefined }), { projectId: PROJECT, jwks: JWKS }), /auth_time/);
  await assert.rejects(verifyIdToken(await sign({ auth_time: now + 7200 }), { projectId: PROJECT, jwks: JWKS }), /auth_time/);
});
test('auth: user_id/sub mismatch rejected', async () => {
  await assert.rejects(verifyIdToken(await sign({ user_id: 'other' }), { projectId: PROJECT, jwks: JWKS }), /user_id/);
});
test('auth: unknown kid triggers one JWKS refresh then verifies', async () => {
  let calls = 0;
  const provider = async (force) => { calls++; return force ? JWKS : { keys: [] }; };
  const a = await verifyIdTokenWithRefresh(await sign(), { projectId: PROJECT, jwksProvider: provider });
  assert.equal(a.uid, 'user-1'); assert.equal(calls, 2);
});

// Fake Firestore with serialized transactions (models contention retry:
// transactions run one-at-a-time; second re-reads redeemed status).
function fakeDb(seed = {}) {
  const docs = new Map(Object.entries(seed)); let tail = Promise.resolve();
  const snap = (path) => ({ exists: docs.has(path), data: () => docs.get(path) });
  return { docs,
    doc: (path) => ({ path, get: async () => snap(path) }),
    runTransaction(fn) {
      const run = tail.then(() => fn({
        get: async (ref) => snap(ref.path),
        update: (ref, v) => docs.set(ref.path, { ...docs.get(ref.path), ...v }),
        set: (ref, v) => docs.set(ref.path, { ...v }),
      }));
      tail = run.catch(() => {}); return run;
    } };
}
test('invite tx: concurrent double-redeem, exactly one wins', async () => {
  const s = memoryStore(); const { token, record } = await createInvitation(s, { createdBy: 'o' });
  const db = fakeDb({ [`platform/invitations/${record.tokenHash}`]: { ...record } });
  const results = await Promise.allSettled([
    redeemInvitationTransactional(db, token, { uid: 'u2' }),
    redeemInvitationTransactional(db, token, { uid: 'u3' }),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter(r => r.status === 'rejected').length, 1);
});
test('stale claims: token role claim ignored, revoked server entitlement denies', async () => {
  const db = fakeDb({ 'platform/entitlements/u2': { uid: 'u2', role: 'BUILDER_MEMBER', revokedAt: Date.now() } });
  // auth object carries a stale OWNER claim — must not matter
  await assert.rejects(requireBuilderCurrent(db,
    { uid: 'u2', isAnonymous: false, claims: { role: 'OWNER' } }), /invitation-only/);
  const db2 = fakeDb({ 'platform/entitlements/u2': { uid: 'u2', role: 'BUILDER_MEMBER', revokedAt: null } });
  assert.equal((await requireBuilderCurrent(db2, { uid: 'u2', isAnonymous: false })).role, 'BUILDER_MEMBER');
});

test('audit: concurrent appends fork chain; serialized queue does not', async () => {
  const forked = [];
  await Promise.all([1,2,3].map(i => appendAudit(forked,
    { actor: 'a'+i, action: 'x', target: 't', result: 'ok', timestamp: i })));
  assert.equal((await verifyAuditChain(forked)).ok, false); // demonstrates race
  const chain = []; const append = makeAuditQueue(chain);
  await Promise.all([1,2,3].map(i => append(
    { actor: 'a'+i, action: 'x', target: 't', result: 'ok', timestamp: i })));
  assert.equal((await verifyAuditChain(chain)).ok, true);
});

test('AUTH_MODE log: logs code only, no token/PII; guest token passes enforce', async () => {
  const logs = []; const orig = console.log; console.log = (s) => logs.push(s);
  try {
    const bad = new Request('https://x/chat', { headers: { Authorization: 'Bearer SECRETTOKENVALUE' } });
    const gate = await companionAuthGate(bad, { AUTH_MODE: 'log', FIREBASE_PROJECT_ID: PROJECT },
      { jwksProvider: async () => JWKS });
    assert.equal(gate.response, null);
    assert.ok(!logs.join(' ').includes('SECRETTOKENVALUE'));
    assert.ok(logs.every(l => { const o = JSON.parse(l); return Object.keys(o).sort().join() === 'code,event,result'; }));
    const guestTok = await sign({ sub: 'guest1', user_id: 'guest1', firebase: { sign_in_provider: 'anonymous' } });
    const guest = new Request('https://x/chat', { headers: { Authorization: `Bearer ${guestTok}` } });
    const g2 = await companionAuthGate(guest, { AUTH_MODE: 'enforce', FIREBASE_PROJECT_ID: PROJECT },
      { jwksProvider: async () => JWKS });
    assert.equal(g2.response, null); assert.equal(g2.auth.isAnonymous, true);
  } finally { console.log = orig; }
});

test('builder fail-closed: store error, JWKS error, missing project all deny', async () => {
  const tok = await sign();
  const req = () => new Request('https://b/builder/ping', { headers: { Authorization: `Bearer ${tok}` } });
  const h1 = makeHandler({ store: { getEntitlement: async () => { throw new Error('db down'); } },
    projectId: PROJECT, jwksProvider: async () => JWKS });
  assert.ok((await h1(req())).status >= 400);
  const h2 = makeHandler({ store: memoryStore(), projectId: PROJECT,
    jwksProvider: async () => { throw new Error('jwks down'); } });
  assert.ok((await h2(req())).status >= 400);
  const h3 = makeHandler({ store: memoryStore(), projectId: undefined, jwksProvider: async () => JWKS });
  assert.equal((await h3(req())).status, 401);
});
