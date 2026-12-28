// Account deletion coverage: Companion + Builder + platform (offline prep).
// Plan is explicit and testable; execution deletes docs, never audit chain
// (audit retains actor/action only, no private content — documented policy).
export function deletionPlan(uid, appId = 'default-grief-support-app') {
  return {
    uid,
    companion: [
      `artifacts/${appId}/users/${uid}/journalEntries`,
      `artifacts/${appId}/users/${uid}/memoryProfile`,
      `artifacts/${appId}/users/${uid}/memoryLog`,
      `artifacts/${appId}/users/${uid}/blockedAuthors`],
    companionDocsByAuthor: [`artifacts/${appId}/public/data/remembranceWall (authorId=${uid})`],
    builder: [`builder/profiles/${uid}`, `builder/projects (ownerUid=${uid}, incl. conversations/agentRuns)`],
    platform: [`platform/users/${uid}`, `platform/entitlements/${uid}`],
    retained: ['platform/auditHead (actor/action/result only, no private content)'],
    authUser: 'Firebase Auth user deletion last (Admin SDK / REST, live only)',
  };
}
export async function executeDeletion(store, uid, { appId, listOwnedProjects } = {}) {
  const deleted = [];
  const delColl = async (coll) => {
    for (const d of await store.list(coll)) { await store.delete(`${coll}/${d.id}`); deleted.push(`${coll}/${d.id}`); }
  };
  const plan = deletionPlan(uid, appId);
  for (const coll of plan.companion) await delColl(coll);
  if (listOwnedProjects) for (const p of await listOwnedProjects(uid)) {
    await delColl(`builder/projects/${p.id}/conversations`);
    await delColl(`builder/projects/${p.id}/agentRuns`);
    await store.delete(`builder/projects/${p.id}`); deleted.push(`builder/projects/${p.id}`);
  }
  for (const doc of [`builder/profiles/${uid}`, `platform/users/${uid}`, `platform/entitlements/${uid}`]) {
    await store.delete(doc); deleted.push(doc);
  }
  return { uid, deleted, retained: plan.retained, authUserPending: true };
}
