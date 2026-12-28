// OWNER bootstrap (offline prep + local rehearsal). One-time: only when no
// OWNER entitlement exists; requires bootstrap secret supplied out-of-band
// (env/secret manager in production, never chat/repo) + non-anonymous user.
import { ROLES, InviteError } from './invitations.mjs';
export async function bootstrapOwner(store, { uid, isAnonymous, bootstrapSecret, expectedSecret, now = Date.now() }) {
  if (!uid || isAnonymous) throw new InviteError('bootstrap/anonymous', 'Real account required', 401);
  if (!expectedSecret || !bootstrapSecret || bootstrapSecret !== expectedSecret)
    throw new InviteError('bootstrap/bad-secret', 'Invalid bootstrap secret', 403);
  const existing = await store.getEntitlement(uid);
  if (existing && !existing.revokedAt && existing.role === ROLES.OWNER)
    return { ...existing, alreadyOwner: true };
  if (store.listEntitlements) {
    const all = await store.listEntitlements();
    if (all.some((e) => e.role === ROLES.OWNER && !e.revokedAt))
      throw new InviteError('bootstrap/owner-exists', 'OWNER already bootstrapped', 409);
  }
  const ent = { uid, role: ROLES.OWNER, grantedAt: now, grantedVia: 'bootstrap',
    invitationHash: null, revokedAt: null };
  await store.putEntitlement(uid, ent);
  return ent;
}
