import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ACTIVATION_PHRASE, GENERIC_COMPANION_RESPONSE,
  isActivationPhrase, checkBuilderAuthorization, createModeSession }
  from '../src/activation.mjs';

const entitled = async () => ({ authorized: true, role: 'BUILDER_MEMBER' });
const notEntitled = async () => ({ authorized: false, role: null });

test('default phrase is Scanista; exact match only', () => {
  assert.equal(DEFAULT_ACTIVATION_PHRASE, 'Scanista');
  assert.equal(isActivationPhrase('Scanista'), true);
  assert.equal(isActivationPhrase('Scanista please'), false);
  assert.equal(isActivationPhrase('my Scanista app'), false);
  assert.equal(isActivationPhrase(''), false);
  assert.equal(isActivationPhrase(null), false);
});

test('case and whitespace variations recognized (text + voice transcript)', () => {
  for (const v of ['scanista', 'SCANISTA', '  Scanista  ', '\tScAnIsTa\n', 'Scanista.'])
    assert.equal(isActivationPhrase(v), true, JSON.stringify(v));
});

test('authorized text activation opens Builder, phrase saved nowhere', async () => {
  const s = createModeSession({ checkAuthorization: entitled });
  await s.submitCompanion('I miss my mom today');
  const r = await s.submitCompanion('Scanista');
  assert.deepEqual([r.activated, r.authorized, r.mode], [true, true, 'builder']);
  assert.equal(s.mode, 'builder');
  const all = JSON.stringify([s.companionHistory, s.builderHistory, s.journalEntries, s.memoryLog]);
  assert.ok(!/scanista/i.test(all), 'phrase must not leak into any history/journal/memory');
  assert.equal(s.companionHistory.length, 1); // prior conversation preserved
});

test('authorized voice activation opens Builder', async () => {
  const s = createModeSession({ checkAuthorization: entitled });
  const r = await s.submitCompanion(' scanista. ', { source: 'voice' });
  assert.deepEqual([r.activated, r.authorized, r.source], [true, true, 'voice']);
  assert.equal(s.companionHistory.length, 0);
});

test('unauthorized: stays in Companion, generic response, no Builder exposure', async () => {
  const s = createModeSession({ checkAuthorization: notEntitled });
  const r = await s.submitCompanion('SCANISTA');
  assert.deepEqual([r.activated, r.authorized, r.mode], [true, false, 'companion']);
  assert.equal(r.response, GENERIC_COMPANION_RESPONSE);
  assert.ok(!/builder|entitle|invitation|authoriz/i.test(r.response));
  assert.equal(s.companionHistory.length, 0);
  assert.equal(s.submitBuilder('deploy').accepted, false);
});

test('failed authentication fails closed', async () => {
  const s = createModeSession({ checkAuthorization: async () => { throw new Error('network'); } });
  const r = await s.submitCompanion('Scanista', { source: 'voice' });
  assert.deepEqual([r.authorized, r.mode], [false, 'companion']);
});

test('phrase alone never grants access without server check', async () => {
  assert.throws(() => createModeSession({}), /checkAuthorization/);
  const r = await checkBuilderAuthorization({}); // not configured
  assert.equal(r.authorized, false);
});

test('checkBuilderAuthorization interprets /builder/me, fails closed', async () => {
  const mk = (body, ok = true) => async () => ({ ok, json: async () => body });
  const tok = async () => 'token';
  assert.equal((await checkBuilderAuthorization(
    { fetchFn: mk({ role: 'OWNER' }), getIdToken: tok })).authorized, true);
  assert.equal((await checkBuilderAuthorization(
    { fetchFn: mk({ role: 'BUILDER_MEMBER' }), getIdToken: tok })).authorized, true);
  assert.equal((await checkBuilderAuthorization(
    { fetchFn: mk({ role: 'COMPANION_MEMBER' }), getIdToken: tok })).authorized, false);
  assert.equal((await checkBuilderAuthorization(
    { fetchFn: mk({}, false), getIdToken: tok })).authorized, false);
  assert.equal((await checkBuilderAuthorization(
    { fetchFn: mk({ role: 'OWNER' }), getIdToken: async () => null })).authorized, false);
  assert.equal((await checkBuilderAuthorization(
    { fetchFn: async () => { throw new Error('down'); }, getIdToken: tok })).authorized, false);
});

test('no cross-contamination; return preserves both conversations', async () => {
  const s = createModeSession({ checkAuthorization: entitled });
  await s.submitCompanion('grief thought, private');
  await s.submitCompanion('Scanista');
  s.submitBuilder('inspect this project');
  const back = s.returnToCompanion();
  assert.equal(back.mode, 'companion');
  assert.deepEqual(s.companionHistory.map(m => m.content), ['grief thought, private']);
  assert.deepEqual(s.builderHistory.map(m => m.content), ['inspect this project']);
  // Re-activate: Builder conversation still there, Companion untouched.
  await s.submitCompanion('scanista');
  assert.equal(s.builderHistory.length, 1);
  assert.equal(s.companionHistory.length, 1);
});

test('owner-configurable phrase replaces default', async () => {
  const s = createModeSession({ checkAuthorization: entitled });
  s.setPhrase('Quiet Door');
  assert.equal((await s.submitCompanion('Scanista')).activated, false);
  assert.equal(s.companionHistory.length, 1); // now ordinary text
  const r = await s.submitCompanion(' quiet   door ', { source: 'voice' });
  assert.deepEqual([r.activated, r.authorized], [true, true]);
  assert.throws(() => s.setPhrase('  '), /non-empty/);
});
