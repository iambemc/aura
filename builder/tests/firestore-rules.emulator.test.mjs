// Firestore Emulator rules tests — EXECUTABLE, but NOT RUN in this
// environment (no firebase-tools, no Java; verified 2026-12-27).
// Do NOT report these as passed until actually executed.
// Run (Phase 1, after approval):
//   npm i -D @firebase/rules-unit-testing firebase firebase-tools
//   firebase emulators:exec --only firestore "node --test tests/firestore-rules.emulator.test.mjs"
// Requires firebase.json pointing firestore.rules at a copy of
// firestore.rules.draft in a test project; never publish untested.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let env, assertFails, assertSucceeds, doc, getDoc, setDoc, updateDoc;
const RUN = process.env.FIRESTORE_EMULATOR_HOST;
before(async () => {
  if (!RUN) return;
  const rt = await import('@firebase/rules-unit-testing');
  ({ assertFails, assertSucceeds } = rt);
  ({ doc, getDoc, setDoc, updateDoc } = await import('firebase/firestore'));
  env = await rt.initializeTestEnvironment({
    projectId: 'aura-rules-test',
    firestore: { rules: readFileSync(new URL('../firestore.rules.draft', import.meta.url), 'utf8') },
  });
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'platform/entitlements/member1'),
      { uid: 'member1', role: 'BUILDER_MEMBER', revokedAt: null });
    await setDoc(doc(db, 'platform/entitlements/revoked1'),
      { uid: 'revoked1', role: 'BUILDER_MEMBER', revokedAt: 123 });
    await setDoc(doc(db, 'platform/entitlements/owner1'),
      { uid: 'owner1', role: 'OWNER', revokedAt: null });
    await setDoc(doc(db, 'builder/projects/p1'),
      { ownerUid: 'member1', name: 'P', shareUids: [], createdAt: 1, updatedAt: 1 });
    await setDoc(doc(db, 'artifacts/app/users/member1/memoryLog/e1'),
      { title: 't', story: 's', memoryDate: '2020-01-01', timestamp: 1 });
    await setDoc(doc(db, 'platform/audit/a1'), { actor: 'owner1', action: 'x' });
  });
});
after(async () => { if (env) await env.cleanup(); });

const t = (name, fn) => test(name,
  RUN ? {} : { skip: 'NOT RUN — no Firestore emulator in this environment' }, fn);
const as = (uid, provider = 'password') =>
  env.authenticatedContext(uid, { firebase: { sign_in_provider: provider } }).firestore();

t('rules: companion-only cannot read builder project', async () => {
  await assertFails(getDoc(doc(as('plain1'), 'builder/projects/p1')));
});
t('rules: builder member reads own project; revoked entitlement denied', async () => {
  await assertSucceeds(getDoc(doc(as('member1'), 'builder/projects/p1')));
  await assertFails(getDoc(doc(as('revoked1'), 'builder/projects/p1')));
});
t('rules: anonymous denied builder', async () => {
  await assertFails(getDoc(doc(as('guest1', 'anonymous'), 'builder/projects/p1')));
});
t('rules: client cannot write entitlements/invitations/audit', async () => {
  await assertFails(setDoc(doc(as('member1'), 'platform/entitlements/member1'),
    { uid: 'member1', role: 'OWNER', revokedAt: null }));
  await assertFails(setDoc(doc(as('owner1'), 'platform/invitations/abc'), { role: 'OWNER' }));
  await assertFails(setDoc(doc(as('owner1'), 'platform/audit/a2'), { actor: 'x' }));
});
t('rules: builder cannot read another user memoryLog (isolation)', async () => {
  await assertFails(getDoc(doc(as('owner1'), 'artifacts/app/users/member1/memoryLog/e1')));
  await assertSucceeds(getDoc(doc(as('member1'), 'artifacts/app/users/member1/memoryLog/e1')));
});
t('rules: audit read owner-only', async () => {
  await assertSucceeds(getDoc(doc(as('owner1'), 'platform/audit/a1')));
  await assertFails(getDoc(doc(as('member1'), 'platform/audit/a1')));
});
t('rules: project update rejects injected companion fields', async () => {
  await assertFails(updateDoc(doc(as('member1'), 'builder/projects/p1'),
    { memoryProfile: { lovedOneName: 'X' } }));
});
t('rules: journal owner-only regression', async () => {
  await assertFails(getDoc(doc(as('plain1'), 'artifacts/app/users/member1/journalEntries/j1')));
});
assert.ok(true);
