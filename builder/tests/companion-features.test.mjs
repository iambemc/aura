import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CompanionFeatures, createInMemoryStore, firestoreRestStore,
  normalizeStore, computeUpcomingDates } from '../src/companion-features.mjs';
import { createCompanionClient, buildCompanionContext, detectCrisis }
  from '../src/companion-client.mjs';
import { FirestoreRest, encodeFields } from '../src/firestore-rest.mjs';

const alice = { uid: 'alice' }, bob = { uid: 'bob' };
function setup() {
  let n = 0;
  const store = createInMemoryStore();
  const fx = new CompanionFeatures({ store, now: () => 1700000000000 + (n++),
    idGen: () => `id${++n}` });
  return { store, fx };
}

// JOURNAL CRUD + privacy
test('journal: create/list/get/update/delete, private by default', async () => {
  const { fx } = setup();
  const e = await fx.createJournalEntry(alice, { title: 'Today', content: 'Heavy day.' });
  assert.equal(e.visibility, 'private');
  assert.equal((await fx.listJournalEntries(alice)).length, 1);
  assert.equal((await fx.getJournalEntry(alice, e.id)).content, 'Heavy day.');
  const up = await fx.updateJournalEntry(alice, e.id, { content: 'A little lighter.' });
  assert.equal(up.content, 'A little lighter.');
  assert.equal(up.timestamp, e.timestamp); // creation time preserved
  await assert.rejects(fx.createJournalEntry(alice, { content: '  ' }), /required/);
  await assert.rejects(fx.createJournalEntry(alice, { content: 'x'.repeat(20001) }), /exceeds/);
  await fx.deleteJournalEntry(alice, e.id);
  assert.equal((await fx.listJournalEntries(alice)).length, 0);
  await assert.rejects(fx.getJournalEntry(alice, e.id), /not found/);
});

// MEMORY PROFILE + IMPORTANT DATES CRUD
test('memory profile: set/get/update/delete + validation', async () => {
  const { fx } = setup();
  assert.equal(await fx.getMemoryProfile(alice), null);
  const p = await fx.setMemoryProfile(alice, { lovedOneName: 'Mom',
    relationship: 'mother', birthday: '1950-03-04', passingDate: '2024-12-25' });
  assert.equal(p.visibility, 'private');
  const up = await fx.updateMemoryProfile(alice, { supportPreferences: 'Gentle, no platitudes' });
  assert.equal(up.lovedOneName, 'Mom'); // merge keeps existing fields
  assert.equal(up.supportPreferences, 'Gentle, no platitudes');
  await assert.rejects(fx.setMemoryProfile(alice, { lovedOneName: 'X', birthday: '2024-02-30' }), /real YYYY-MM-DD/);
  await assert.rejects(fx.setMemoryProfile(alice, { lovedOneName: 'X', projectId: 'p1' }), /Builder field/);
  await fx.deleteMemoryProfile(alice);
  assert.equal(await fx.getMemoryProfile(alice), null);
});

test('important dates: add/update/remove + upcoming calculation', async () => {
  const { fx } = setup();
  await assert.rejects(fx.addImportantDate(alice, { label: 'X', date: '2020-01-01' }), /memory profile/);
  await fx.setMemoryProfile(alice, { lovedOneName: 'Mom', birthday: '1950-01-10',
    passingDate: '2024-12-25' });
  const d = await fx.addImportantDate(alice, { label: 'Her garden day', date: '2020-06-15' });
  const oneOff = await fx.addImportantDate(alice,
    { label: 'Memorial service', date: '2027-01-05', recurring: false });
  await fx.addImportantDate(alice, { label: 'Past one-off', date: '2020-01-01', recurring: false });
  assert.equal((await fx.listImportantDates(alice)).length, 3);
  const renamed = await fx.updateImportantDate(alice, d.id, { label: 'Garden day' });
  assert.equal(renamed.label, 'Garden day');

  const upcoming = await fx.upcomingImportantDates(alice, { from: '2026-12-27', withinDays: 60 });
  // Dec 25 passing anniversary already passed -> next is 2027-12-25 (outside 60d);
  // memorial 2027-01-05 (9d), birthday 2027-01-10 (14d). Past one-off excluded.
  assert.deepEqual(upcoming.map((u) => [u.label, u.nextDate, u.daysUntil]), [
    ['Memorial service', '2027-01-05', 9],
    ["Mom's birthday", '2027-01-10', 14],
  ]);
  await fx.removeImportantDate(alice, oneOff.id);
  assert.equal((await fx.listImportantDates(alice)).length, 2);
  await assert.rejects(fx.removeImportantDate(alice, 'nope'), /not found/);
});

test('upcoming: today, year wrap, Feb 29 -> Feb 28, withinDays filter', () => {
  const out = computeUpcomingDates([
    { label: 'Today', date: '1990-12-27' },
    { label: 'Leap', date: '2000-02-29' },
    { label: 'Far', date: '1990-07-04' },
  ], { from: '2026-12-27', withinDays: 90 });
  assert.deepEqual(out.map((u) => [u.label, u.nextDate, u.daysUntil, u.isToday]), [
    ['Today', '2026-12-27', 0, true],
    ['Leap', '2027-02-28', 63, false],
  ]);
});

// MEMORY LOG CRUD
test('memory log: create/list/get/update/delete', async () => {
  const { fx } = setup();
  const m = await fx.createMemoryLogEntry(alice,
    { title: 'Sunday pancakes', story: 'She always...', memoryDate: '2019-05-12' });
  assert.equal(m.visibility, 'private');
  assert.equal((await fx.listMemoryLog(alice))[0].title, 'Sunday pancakes');
  const up = await fx.updateMemoryLogEntry(alice, m.id, { story: 'She always sang.' });
  assert.equal(up.story, 'She always sang.');
  await fx.deleteMemoryLogEntry(alice, m.id);
  assert.equal((await fx.listMemoryLog(alice)).length, 0);
});

// CROSS-USER DENIAL (owner-only)
test('cross-user: private reads/writes/deletes/export/settings denied', async () => {
  const { fx } = setup();
  const e = await fx.createJournalEntry(alice, { content: 'private' });
  const m = await fx.createMemoryLogEntry(alice, { title: 't', story: 's' });
  await fx.setMemoryProfile(alice, { lovedOneName: 'Mom' });
  await fx.updateSettings(alice, { displayName: 'Alice' });
  for (const attempt of [
    () => fx.listJournalEntries(bob, { ownerUid: 'alice' }),
    () => fx.getJournalEntry(bob, e.id, { ownerUid: 'alice' }),
    () => fx.updateJournalEntry(bob, e.id, { ownerUid: 'alice', content: 'hacked' }),
    () => fx.deleteJournalEntry(bob, e.id, { ownerUid: 'alice' }),
    () => fx.getMemoryProfile(bob, { ownerUid: 'alice' }),
    () => fx.getMemoryLogEntry(bob, m.id, { ownerUid: 'alice' }),
    () => fx.deleteMemoryLogEntry(bob, m.id, { ownerUid: 'alice' }),
    () => fx.listBlockedAuthors(bob, { ownerUid: 'alice' }),
    () => fx.getSettings(bob, { ownerUid: 'alice' }),
    () => fx.exportMyData(bob, { ownerUid: 'alice' }),
    () => fx.deleteAccount(bob, { ownerUid: 'alice', confirm: 'DELETE' }),
  ]) await assert.rejects(attempt(), (err) => err.status === 403);
  // Bob's own namespace is simply empty — no leak of Alice's data.
  assert.equal((await fx.listJournalEntries(bob)).length, 0);
  assert.equal(await fx.getMemoryProfile(bob), null);
  await assert.rejects(fx.listJournalEntries(null), (err) => err.status === 401);
  await assert.rejects(fx.createJournalEntry({ uid: 'a/b' }, { content: 'x' }), /Sign-in/);
});

// WALL + REPORT/BLOCK
test('wall: post/list/edit/heart/delete; author-only edit/delete', async () => {
  const { fx } = setup();
  const post = await fx.createWallPost(alice, { content: 'Thinking of Mom today.' });
  assert.equal(post.hearts, 0); assert.equal(post.visibility, 'community');
  assert.equal((await fx.listWallPosts(bob)).length, 1);
  assert.equal((await fx.heartWallPost(bob, post.id)).hearts, 1);
  await assert.rejects(fx.updateWallPost(bob, post.id, { content: 'hijack' }), /author/);
  await assert.rejects(fx.deleteWallPost(bob, post.id), /author/);
  const edited = await fx.updateWallPost(alice, post.id, { content: 'Thinking of her garden.' });
  assert.equal(edited.hearts, 1); // hearts preserved on edit
  await assert.rejects(fx.createWallPost(alice, { content: '' }), /required/);
  await assert.rejects(fx.createWallPost(null, { content: 'anon' }), /Sign-in/);
  await fx.deleteWallPost(alice, post.id);
  assert.equal((await fx.listWallPosts(bob)).length, 0);
});

test('wall: report hides for reporter only; block hides author; unblock restores', async () => {
  const { fx } = setup();
  const bad = await fx.createWallPost(alice, { content: 'spammy post' });
  const kind = await fx.createWallPost(alice, { content: 'kind post' });
  const carol = { uid: 'carol' };

  await assert.rejects(fx.reportWallPost(alice, bad.id, {}), /own post/);
  const report = await fx.reportWallPost(bob, bad.id, { reason: 'spam' });
  assert.equal(report.hiddenForReporter, true);
  assert.deepEqual((await fx.listWallPosts(bob)).map((p) => p.id), [kind.id]);
  assert.equal((await fx.listWallPosts(carol)).length, 2); // others unaffected
  await assert.rejects(fx.getWallPost(bob, bad.id), /not found/); // hidden, not leaked
  // Re-report is idempotent (deterministic report id).
  await fx.reportWallPost(bob, bad.id, { reason: 'spam again' });

  await assert.rejects(fx.blockAuthor(bob, 'bob'), /yourself/);
  await fx.blockAuthor(bob, 'alice');
  assert.deepEqual(await fx.listBlockedAuthors(bob).then((b) => b.map((x) => x.blockedUid)), ['alice']);
  assert.equal((await fx.listWallPosts(bob)).length, 0); // all Alice posts hidden
  await fx.unblockAuthor(bob, 'alice');
  assert.deepEqual((await fx.listWallPosts(bob)).map((p) => p.id), [kind.id]); // reported stays hidden
});

// ACCOUNT SETTINGS
test('settings: defaults, update, preference validation, no role field', async () => {
  const { fx, store } = setup();
  const s0 = await fx.getSettings(alice);
  assert.equal(s0.preferences.theme, 'system');
  assert.equal(s0.preferences.reminderDaysBefore, 7);
  const s1 = await fx.updateSettings(alice,
    { displayName: 'Alice', preferences: { theme: 'dark', reminderDaysBefore: 3 } });
  assert.equal(s1.displayName, 'Alice');
  assert.equal(s1.preferences.theme, 'dark');
  assert.equal(s1.preferences.voiceEnabled, true); // defaults merged
  const stored = await store.get('platform/users/alice');
  assert.deepEqual(Object.keys(stored).sort(), ['createdAt', 'displayName', 'preferences']);
  await assert.rejects(fx.updateSettings(alice, { preferences: { theme: 'neon' } }), /theme/);
  await assert.rejects(fx.updateSettings(alice, { preferences: { reminderDaysBefore: 99 } }), /0-30/);
  await assert.rejects(fx.updateSettings(alice, { role: 'OWNER' }), /Unknown/);
});

// EXPORT + DELETION
test('export: only own data; deletion removes all incl. wall/reports/builder/platform', async () => {
  const { fx, store } = setup();
  await fx.createJournalEntry(alice, { content: 'dear diary' });
  await fx.setMemoryProfile(alice, { lovedOneName: 'Mom' });
  await fx.createMemoryLogEntry(alice, { title: 't', story: 's' });
  await fx.updateSettings(alice, { displayName: 'Alice' });
  const myPost = await fx.createWallPost(alice, { content: 'mine' });
  const bobPost = await fx.createWallPost(bob, { content: 'bob stays' });
  await fx.reportWallPost(alice, bobPost.id, { reason: 'x' });
  await fx.reportWallPost(bob, myPost.id, { reason: 'y' });
  await fx.blockAuthor(alice, 'bob');
  await store.set('builder/projects/p1', { ownerUid: 'alice', name: 'P' });
  await store.set('builder/projects/p1/conversations/c1', { messages: [] });
  await store.set('builder/projects/p2', { ownerUid: 'bob', name: 'Q' });
  await store.set('builder/profiles/alice', { mode: 'learn' });
  await store.set('platform/entitlements/alice', { role: 'BUILDER_MEMBER' });

  const exp = await fx.exportMyData(alice);
  assert.equal(exp.journalEntries.length, 1);
  assert.equal(exp.wallPosts.length, 1);
  assert.equal(exp.reportsMade.length, 1);
  assert.ok(!JSON.stringify(exp).includes('bob stays'));

  await assert.rejects(fx.deleteAccount(alice, {}), /confirm/);
  const result = await fx.deleteAccount(alice, { confirm: 'DELETE' });
  assert.equal(result.authUserPending, true); // Firebase Auth deletion is live-only
  assert.equal((await fx.listJournalEntries(alice)).length, 0);
  assert.equal(await fx.getMemoryProfile(alice), null);
  assert.equal((await fx.listMemoryLog(alice)).length, 0);
  assert.equal((await fx.listBlockedAuthors(alice)).length, 0);
  assert.equal((await fx.getSettings(alice)).displayName, '');
  assert.deepEqual((await fx.listWallPosts(bob)).map((p) => p.id), [bobPost.id]);
  assert.equal(await store.get('builder/projects/p1'), null);
  assert.equal(await store.get('builder/projects/p1/conversations/c1'), null);
  assert.ok(await store.get('builder/projects/p2')); // Bob untouched
  assert.equal(await store.get('platform/entitlements/alice'), null);
  const reportsLeft = await store.list('artifacts/default-grief-support-app/public/data/reports');
  assert.equal(reportsLeft.length, 0); // mine + reports about my deleted post
});

test('clearCompanionData: wipes companion, keeps settings/account', async () => {
  const { fx } = setup();
  await fx.createJournalEntry(alice, { content: 'x' });
  await fx.updateSettings(alice, { displayName: 'Alice' });
  await fx.createWallPost(alice, { content: 'mine' });
  await fx.clearCompanionData(alice, { confirm: 'DELETE' });
  assert.equal((await fx.listJournalEntries(alice)).length, 0);
  assert.equal((await fx.listWallPosts(alice)).length, 0);
  assert.equal((await fx.getSettings(alice)).displayName, 'Alice');
});

// STORE ADAPTERS
test('firestore REST adapter interface compatibility (mock fetch)', async () => {
  const docs = new Map();
  const fetchImpl = async (url, opts = {}) => {
    const json = (b, s = 200) => ({ ok: s < 300, status: s, json: async () => b });
    const path = decodeURIComponent(url.split('/documents/')[1] || '').split('?')[0];
    const method = opts.method || 'GET';
    if (method === 'PATCH') { docs.set(path, JSON.parse(opts.body).fields); return json({ name: path }); }
    if (method === 'DELETE') { docs.delete(path); return json({}); }
    if (docs.has(path)) return json({ name: path, fields: docs.get(path) });
    const children = [...docs.entries()]
      .filter(([p]) => p.startsWith(path + '/') && !p.slice(path.length + 1).includes('/'));
    if (children.length || url.includes('?pageSize='))
      return json({ documents: children.map(([p, f]) => ({ name: `x/${p}`, fields: f })) });
    return json({}, 404);
  };
  const rest = new FirestoreRest({ projectId: 'p', fetchImpl, tokenProvider: async () => 'tok' });
  for (const store of [firestoreRestStore(rest), normalizeStore(rest)]) {
    docs.clear();
    const fx = new CompanionFeatures({ store });
    const e = await fx.createJournalEntry(alice, { title: 'T', content: 'via REST adapter' });
    assert.equal((await fx.getJournalEntry(alice, e.id)).content, 'via REST adapter');
    assert.equal((await fx.listJournalEntries(alice)).length, 1);
    await fx.deleteJournalEntry(alice, e.id);
    assert.equal((await fx.listJournalEntries(alice)).length, 0);
  }
  assert.ok(encodeFields({ a: 1 })); // encode path exercised by adapter writes
});

// CHAT CLIENT CONTRACT
test('chat client: POST /chat contract, allowlisted context, auth header', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    return { ok: true, status: 200, json: async () => ({ reply: 'I am here.' }) };
  };
  const client = createCompanionClient({ baseUrl: 'https://worker.example/',
    fetchImpl, getIdToken: async () => 'id-token-1' });
  const r = await client.sendChat({ message: 'I miss her today',
    memoryProfile: { lovedOneName: 'Mom', relationship: 'mother', updatedAt: 1,
      importantDates: [{ label: 'Garden day', date: '2020-06-15', note: 'private note' }] },
    memoryLog: [{ title: 'Sunday pancakes', story: 'FULL STORY MUST NOT SEND' }] });
  assert.deepEqual(r, { reply: 'I am here.', crisis: false, source: 'server' });
  assert.equal(calls[0].url, 'https://worker.example/chat');
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer id-token-1');
  assert.deepEqual(calls[0].body, { message: 'I miss her today', context: {
    memoryProfile: { lovedOneName: 'Mom', relationship: 'mother',
      importantDates: [{ label: 'Garden day', date: '2020-06-15' }] },
    memoryLogTitles: ['Sunday pancakes'] } });
  assert.ok(!JSON.stringify(calls[0].body).includes('FULL STORY'));
  assert.ok(!JSON.stringify(calls[0].body).includes('private note'));
});

test('chat client: crisis keyword short-circuits, no network call', async () => {
  let called = false;
  const client = createCompanionClient({ baseUrl: 'https://worker.example',
    fetchImpl: async () => { called = true; throw new Error('must not be called'); } });
  for (const msg of ['I want to kill myself', 'sometimes I think about suicide',
    "I don't want to live anymore"]) {
    const r = await client.sendChat({ message: msg });
    assert.equal(r.crisis, true);
    assert.equal(r.source, 'client-precheck');
    assert.match(r.reply, /988/);
    assert.ok(r.resources.some((x) => /741741/.test(x.action)));
  }
  assert.equal(called, false);
  assert.equal(detectCrisis('I miss her so much it hurts').isCrisis, false);
});

test('chat client: server crisis is authoritative when pre-check misses', async () => {
  const client = createCompanionClient({ baseUrl: 'https://worker.example',
    fetchImpl: async () => ({ ok: true, status: 200,
      json: async () => ({ reply: 'Please call 988.', crisis: true }) }) });
  const r = await client.sendChat({ message: 'I have a plan for tonight' });
  assert.equal(r.crisis, true);
  assert.equal(r.source, 'server');
  assert.ok(r.resources.length >= 2);
});

test('chat client: builder fields rejected everywhere; errors surfaced', async () => {
  const client = createCompanionClient({ baseUrl: 'https://worker.example',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ reply: 'x' }) }) });
  await assert.rejects(client.sendChat({ message: 'hi', projectId: 'p1' }), /Builder field/);
  await assert.rejects(client.sendChat({ message: 'hi',
    context: { memoryProfile: { lovedOneName: 'M' }, repository: 'repo' } }), /Builder field/);
  await assert.rejects(client.sendChat({ message: 'hi',
    context: { journalEntries: [{ content: 'private' }] } }), /only memoryProfile/);
  assert.throws(() => buildCompanionContext({ memoryProfile: { codebase: 'x' } }), /Builder field/);
  await assert.rejects(client.sendChat({ message: '  ' }), /required/);

  const failing = createCompanionClient({ baseUrl: 'https://worker.example',
    fetchImpl: async () => ({ ok: false, status: 401,
      json: async () => ({ error: 'Sign-in required', code: 'auth/required' }) }) });
  await assert.rejects(failing.sendChat({ message: 'hi' }),
    (e) => e.status === 401 && e.code === 'auth/required');
  const down = createCompanionClient({ baseUrl: 'https://worker.example',
    fetchImpl: async () => { throw new Error('socket hangup'); } });
  await assert.rejects(down.sendChat({ message: 'hi' }), (e) => e.status === 503);
  assert.throws(() => createCompanionClient({ baseUrl: 'http://evil.example' }), /https/);
});
