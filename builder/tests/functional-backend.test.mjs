// Functional backend tests (offline). The model provider here is
// createFakeProvider — a labeled TEST DOUBLE, not a model. Gemini is
// exercised only through an injected mock fetch; no network, no real key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createGeminiProvider, createFakeProvider } from '../src/model-provider.mjs';
import { AGENTS, AGENT_IDS, classifyIntent, runAgent, validateAgentOutput } from '../src/agents.mjs';
import { builderChat } from '../src/builder-chat.mjs';
import { memoryStore, ROLES } from '../src/invitations.mjs';
import { memoryDocStore } from '../src/projects.mjs';
import { makeAuditService } from '../src/audit-store.mjs';
import { makeHandler } from '../builder-worker.js';

// --- auth fixture (same pattern as continue.test.mjs) ---
const b64url = (b) => Buffer.from(b).toString('base64url');
const { publicKey, privateKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', publicKey); jwk.kid = 'k1';
const JWKS = { keys: [jwk] }; const PROJECT = 'aura-test';
async function token(uid, provider = 'password') {
  const now = Math.floor(Date.now() / 1000);
  const h = b64url(JSON.stringify({ alg: 'RS256', kid: 'k1' }));
  const p = b64url(JSON.stringify({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT,
    sub: uid, user_id: uid, iat: now - 5, auth_time: now - 5, exp: now + 3600,
    firebase: { sign_in_provider: provider } }));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(sig)}`;
}
async function setup({ withAudit = true } = {}) {
  const store = memoryStore(); const docStore = memoryDocStore();
  await store.putEntitlement('owner', { uid: 'owner', role: ROLES.OWNER, revokedAt: null });
  await store.putEntitlement('member', { uid: 'member', role: ROLES.BUILDER_MEMBER, revokedAt: null });
  await store.putEntitlement('member2', { uid: 'member2', role: ROLES.BUILDER_MEMBER, revokedAt: null });
  const audit = withAudit ? makeAuditService(memoryDocStore()) : undefined;
  const provider = createFakeProvider();
  const handler = makeHandler({ store, docStore, projectId: PROJECT,
    jwksProvider: async () => JWKS, provider, audit });
  const call = async (uid, method, path, body, providerName) => {
    const headers = { 'Content-Type': 'application/json' };
    if (uid) headers.Authorization = `Bearer ${await token(uid, providerName)}`;
    const r = await handler(new Request(`https://x${path}`, { method, headers,
      body: body ? JSON.stringify(body) : undefined }));
    return { status: r.status, body: await r.json() };
  };
  return { store, docStore, audit, provider, call };
}

// --- AGENTS: definitions, routing all six, structured output ---
test('agents: six definitions, own prompts/tools/permissions', () => {
  assert.deepEqual([...AGENT_IDS].sort(),
    ['architect', 'coding', 'debug', 'learning', 'security', 'testing']);
  const prompts = new Set();
  for (const id of AGENT_IDS) {
    const a = AGENTS[id];
    assert.ok(a.systemPrompt.length > 50 && !prompts.has(a.systemPrompt), id);
    prompts.add(a.systemPrompt);
    assert.ok(a.tools.length >= 3, id);
    assert.deepEqual(a.permissions.learn.sensitiveOps, [], `${id} learn must have no sensitive ops`);
    assert.ok(a.outputSchema.required.includes('summary'));
  }
  assert.deepEqual(AGENTS.learning.permissions.pro.sensitiveOps, []);
  assert.ok(AGENTS.coding.permissions.pro.sensitiveOps.includes('repo.write'));
  assert.ok(AGENTS.architect.permissions.pro.sensitiveOps.includes('deploy.production'));
});

test('orchestrator: routes all six agents by intent and explicit selection', async () => {
  const cases = {
    architect: 'Design the database schema and system architecture plan',
    coding: 'Write a function to implement this API endpoint',
    debug: 'This error throws a stack trace, debug the crash',
    security: 'Review security permissions and auth injection risks',
    testing: 'Write unit tests and regression coverage for this',
    learning: 'Explain what is an API for a beginner',
  };
  for (const [agent, message] of Object.entries(cases)) {
    assert.equal(classifyIntent(message, { mode: 'learn' }).agent, agent, message);
    const r = await runAgent({ message, mode: 'learn', provider: createFakeProvider(), actor: 'u' });
    assert.equal(r.agent, agent);
    assert.equal(r.structured.agent, agent);
    assert.match(r.text, /FAKE TEST DOUBLE/);
    assert.equal(r.state, 'generated');
    assert.equal(r.executed, false);
    assert.ok(r.auditEvents.some((e) => e.action === 'agent.run' && e.result === 'ok'));
  }
  for (const agent of AGENT_IDS) {
    const r = await builderChat({ message: 'hello', agent, mode: 'pro', provider: createFakeProvider() });
    assert.equal(r.agent, agent);
  }
  await assert.rejects(builderChat({ message: 'hi', agent: 'nope', provider: createFakeProvider() }),
    (e) => e.code === 'agent/unknown');
});

test('structured output: schema validation, mismatch, unproven state downgrade', async () => {
  const good = { agent: 'coding', summary: 's', artifacts: [{ type: 'diff', title: 't', content: 'c' }],
    state: 'generated', approvalsNeeded: [], risks: [] };
  assert.equal(validateAgentOutput(good, { expectedAgent: 'coding' }).summary, 's');
  assert.throws(() => validateAgentOutput({ ...good, summary: '' }), /schema validation/);
  assert.throws(() => validateAgentOutput({ ...good, artifacts: [{}] }), /schema validation/);
  assert.throws(() => validateAgentOutput(good, { expectedAgent: 'debug' }), /mismatch/);
  const downgraded = validateAgentOutput({ ...good, state: 'tested' });
  assert.equal(downgraded.state, 'generated');
  assert.match(downgraded.risks.join(' '), /without execution/);
  // Malformed provider output is rejected, not passed through.
  const bad = createFakeProvider({ handler: () => ({ structured: { agent: 'coding' } }) });
  await assert.rejects(runAgent({ message: 'write code', mode: 'pro', provider: bad }),
    (e) => e.code === 'agent/invalid-output' && e.status === 502);
});

test('approval gate: Pro sensitive op needs approval; Learn denied; provider untouched', async () => {
  const provider = createFakeProvider();
  const gated = await runAgent({ message: 'apply the change', agent: 'coding', mode: 'pro',
    operation: 'repo.write', provider, actor: 'u' });
  assert.equal(gated.approvalRequired, true);
  assert.deepEqual(gated.approvalsNeeded, ['repo.write']);
  assert.equal(gated.state, 'proposed');
  assert.equal(provider.calls.length, 0); // not executed, provider not called
  assert.ok(gated.auditEvents.some((e) => e.action === 'agent.approval_required'));

  const approved = await runAgent({ message: 'apply the change', agent: 'coding', mode: 'pro',
    operation: 'repo.write', approval: { op: 'repo.write', approved: true, approvedBy: 'u' },
    provider, actor: 'u' });
  assert.equal(approved.state, 'approved');
  assert.equal(approved.executed, false); // chat layer never executes
  assert.equal(provider.calls.length, 1);

  // Phrase detection + gate.
  const deploy = await runAgent({ message: 'Deploy this to production now', mode: 'pro',
    provider: createFakeProvider() });
  assert.equal(deploy.approvalRequired, true);
  assert.deepEqual(deploy.approvalsNeeded, ['deploy.production']);
  // Explaining deployment is not an operation.
  const explain = await runAgent({ message: 'Explain how deployment to production works',
    mode: 'learn', provider: createFakeProvider() });
  assert.equal(explain.approvalRequired, false);

  // Learn mode: sensitive op denied even with approval.
  await assert.rejects(runAgent({ message: 'apply', agent: 'coding', mode: 'learn',
    operation: 'repo.write', approval: { op: 'repo.write', approved: true, approvedBy: 'u' },
    provider: createFakeProvider() }), (e) => e.status === 403 && e.code === 'mode/pro-required');
  // Tool outside agent/mode permissions denied.
  await assert.rejects(runAgent({ message: 'hi', agent: 'learning', mode: 'pro',
    tool: 'repo.write', provider: createFakeProvider() }), (e) => e.status === 403);
});

test('isolation: companion fields rejected before provider call', async () => {
  const provider = createFakeProvider();
  for (const context of [{ memoryProfile: {} }, { journalEntries: [] }, { grief: 'x' }, { moodCheckIn: {} }])
    await assert.rejects(runAgent({ message: 'hi', context, provider }),
      (e) => e.code === 'isolation/cross-context');
  assert.equal(provider.calls.length, 0);
});

// --- MODEL PROVIDER ---
test('gemini provider: structured request/response via mock fetch, key in header only', async () => {
  const fakeKey = 'test-key-' + 'x'.repeat(24);
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({
      modelVersion: 'gemini-test',
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(
        { agent: 'coding', summary: 'ok', artifacts: [], state: 'generated', approvalsNeeded: [], risks: [] }) }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } }) };
  };
  const provider = createGeminiProvider({ apiKey: fakeKey, fetchImpl, model: 'gemini-test' });
  const out = await provider.generate({ systemPrompt: 'SYS', agent: 'coding', mode: 'pro',
    messages: [{ role: 'system', content: 'SYS2' }, { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'prev' }],
    responseSchema: AGENTS.coding.outputSchema });
  assert.equal(out.structured.summary, 'ok');
  assert.equal(out.usage.totalTokens, 15);
  assert.ok(!seen[0].url.includes(fakeKey), 'key must not be in URL');
  assert.equal(seen[0].opts.headers['x-goog-api-key'], fakeKey);
  const body = JSON.parse(seen[0].opts.body);
  assert.match(body.systemInstruction.parts[0].text, /SYS/);
  assert.equal(body.contents[1].role, 'model');
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.ok(body.generationConfig.responseSchema);
});

test('gemini provider: missing key fails closed; errors redacted', async () => {
  let called = 0;
  const noKey = createGeminiProvider({ env: {}, fetchImpl: async () => { called++; } });
  await assert.rejects(noKey.generate({ messages: [{ role: 'user', content: 'hi' }] }),
    (e) => e.status === 501 && e.code === 'provider/not-configured');
  assert.equal(called, 0);

  const fakeKey = 'AIza' + 'k'.repeat(32);
  const failing = createGeminiProvider({ apiKey: fakeKey, fetchImpl: async () => ({
    ok: false, status: 400,
    json: async () => ({ error: { message: `bad key ${fakeKey} api_key=${fakeKey}` } }) }) });
  await assert.rejects(failing.generate({ messages: [{ role: 'user', content: 'hi' }] }),
    (e) => e.code === 'provider/http-400' && !e.message.includes(fakeKey) && !e.message.includes('AIza'));
  const network = createGeminiProvider({ apiKey: fakeKey,
    fetchImpl: async () => { throw new Error(`connect failed Bearer ${fakeKey}`); } });
  await assert.rejects(network.generate({ messages: [{ role: 'user', content: 'hi' }] }),
    (e) => e.code === 'provider/network' && !e.message.includes(fakeKey));
});

test('no keys in code: scan src + worker for key-shaped literals', () => {
  const files = [...readdirSync(new URL('../src/', import.meta.url))
    .filter((f) => f.endsWith('.mjs')).map((f) => `../src/${f}`), '../builder-worker.js'];
  const patterns = [/AIza[0-9A-Za-z_-]{30,}/, /\bsk-[A-Za-z0-9_-]{20,}/,
    /gh[pousr]_[A-Za-z0-9]{30,}/, /apiKey\s*[:=]\s*['"][^'"]{8,}['"]/,
    /x-goog-api-key['"]?\s*:\s*['"][^'"]+['"]/];
  for (const f of files) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    for (const re of patterns) assert.ok(!re.test(src), `${f} matches ${re}`);
  }
});

// --- WORKER: owner endpoints, unauthorized, mode + project inspection ---
test('worker owner: invitations create/expire/revoke/list, member+stranger denied', async () => {
  const { call } = await setup();
  assert.equal((await call(null, 'POST', '/builder/invitations', {})).status, 401);
  assert.equal((await call('member', 'POST', '/builder/invitations', {})).status, 403);
  assert.equal((await call('stranger', 'POST', '/builder/invitations', {})).status, 403);
  assert.equal((await call('guest', 'GET', '/builder/ping', null, 'anonymous')).status, 403);

  const created = await call('owner', 'POST', '/builder/invitations', {});
  assert.equal(created.status, 201);
  assert.ok(created.body.invitationToken && created.body.tokenHash);
  // Member cannot expire/revoke/list.
  assert.equal((await call('member', 'POST', '/builder/invitations/expire',
    { tokenHash: created.body.tokenHash })).status, 403);
  assert.equal((await call('member', 'GET', '/builder/invitations')).status, 403);
  // Owner expires it; redemption then fails.
  assert.equal((await call('owner', 'POST', '/builder/invitations/expire',
    { tokenHash: created.body.tokenHash })).body.status, 'expired');
  assert.equal((await call('newbie', 'POST', '/builder/invitations/redeem',
    { token: created.body.invitationToken })).status, 403);

  const second = await call('owner', 'POST', '/builder/invitations', {});
  assert.equal((await call('owner', 'POST', '/builder/invitations/revoke',
    { tokenHash: second.body.tokenHash })).body.status, 'revoked');
  assert.equal((await call('newbie', 'POST', '/builder/invitations/redeem',
    { token: second.body.invitationToken })).status, 403);
  const list = await call('owner', 'GET', '/builder/invitations');
  assert.equal(list.status, 200);
  assert.equal(list.body.invitations.length, 2);
  assert.ok(!JSON.stringify(list.body).includes(second.body.invitationToken));
});

test('worker owner: grant/revoke entitlements, Learn-only enforcement, audit review', async () => {
  const { call } = await setup();
  assert.equal((await call('member', 'POST', '/builder/entitlements/grant',
    { uid: 'newbie' })).status, 403);
  const grant = await call('owner', 'POST', '/builder/entitlements/grant',
    { uid: 'newbie', role: 'BUILDER_MEMBER', allowedModes: ['learn'] });
  assert.equal(grant.status, 200);
  assert.equal((await call('newbie', 'GET', '/builder/ping')).status, 200);
  // Server-side Learn/Pro: Pro chat denied for Learn-only entitlement.
  assert.equal((await call('newbie', 'POST', '/builder/chat',
    { message: 'write code', mode: 'pro' })).status, 403);
  const learn = await call('newbie', 'POST', '/builder/chat',
    { message: 'explain APIs', mode: 'learn' });
  assert.equal(learn.status, 200);
  assert.equal(learn.body.agent, 'learning');
  assert.match(learn.body.text, /FAKE TEST DOUBLE/);
  // Pro project creation also denied.
  assert.equal((await call('newbie', 'POST', '/builder/projects',
    { name: 'P', mode: 'pro' })).status, 403);

  // Audit review: owner only, contains admin actions, no chat content.
  assert.equal((await call('member', 'GET', '/builder/audit')).status, 403);
  const auditRes = await call('owner', 'GET', '/builder/audit');
  assert.equal(auditRes.status, 200);
  assert.ok(auditRes.body.entries.some((e) => e.action === 'entitlement.grant'));
  assert.ok(!JSON.stringify(auditRes.body).includes('explain APIs'));
  assert.equal((await call('owner', 'GET', '/builder/audit/verify')).body.ok, true);

  // Self-revoke lockout protection, then revoke newbie.
  assert.equal((await call('owner', 'POST', '/builder/entitlements/revoke',
    { uid: 'owner' })).status, 403);
  assert.equal((await call('owner', 'POST', '/builder/entitlements/revoke',
    { uid: 'newbie' })).status, 200);
  assert.equal((await call('newbie', 'GET', '/builder/ping')).status, 403);
});

test('worker: audit review fails closed when not configured', async () => {
  const { call } = await setup({ withAudit: false });
  assert.equal((await call('owner', 'GET', '/builder/audit')).status, 503);
  assert.equal((await call('member', 'GET', '/builder/audit')).status, 403);
});

test('worker: project context/file inspection ownership + isolation + mode', async () => {
  const { call } = await setup();
  const secret = 'AIza' + 's'.repeat(30);
  const created = await call('member', 'POST', '/builder/projects', {
    name: 'App', mode: 'learn', techStack: ['js'],
    files: [{ path: 'src/app.js', language: 'js', summary: 'entry',
      content: `const k = "${secret}";` }] });
  assert.equal(created.status, 201);
  const pid = created.body.id;
  assert.ok(!JSON.stringify(created.body).includes(secret), 'secret redacted at write');

  const ctx = await call('member', 'GET', `/builder/projects/${pid}/context`);
  assert.equal(ctx.status, 200);
  assert.equal(ctx.body.projectName, 'App');
  assert.equal(ctx.body.fileSummaries[0].path, 'src/app.js');
  const files = await call('member', 'GET', `/builder/projects/${pid}/files`);
  assert.equal(files.body.files.length, 1);
  const file = await call('member', 'GET', `/builder/projects/${pid}/files/src/app.js`);
  assert.equal(file.status, 200);
  assert.ok(!file.body.content.includes(secret));

  // Other builder member: indistinguishable from not-found. Stranger: 403.
  assert.equal((await call('member2', 'GET', `/builder/projects/${pid}/context`)).status, 404);
  assert.equal((await call('member2', 'GET', `/builder/projects/${pid}/files/src/app.js`)).status, 404);
  assert.equal((await call('stranger', 'GET', `/builder/projects/${pid}/context`)).status, 403);
  assert.equal((await call('member', 'GET', `/builder/projects/${pid}/files/nope.js`)).status, 404);

  // Learn project cannot be escalated to Pro via chat; companion context 400;
  // chat referencing someone else's project 404.
  const conv = await call('member', 'POST', `/builder/projects/${pid}/conversations`, {});
  assert.equal((await call('member', 'POST',
    `/builder/projects/${pid}/conversations/${conv.body.id}/messages`,
    { message: 'write code', mode: 'pro' })).status, 403);
  const okChat = await call('member', 'POST',
    `/builder/projects/${pid}/conversations/${conv.body.id}/messages`,
    { message: 'explain this file', mode: 'learn' });
  assert.equal(okChat.status, 200);
  assert.ok(okChat.body.structured);
  assert.equal((await call('member', 'POST', '/builder/chat',
    { message: 'hi', context: { journalEntries: [] } })).status, 400);
  assert.equal((await call('member2', 'POST', '/builder/chat',
    { message: 'hi', context: { projectId: pid } })).status, 404);
});
