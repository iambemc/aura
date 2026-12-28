// Transactional invitation redemption + server-authoritative authorization
// (offline-prepared, NOT deployed). Second-review addition.
//
// STALE CUSTOM CLAIMS: Firebase custom claims live inside the ID token
// (max 1h) and only refresh on getIdToken(true)/re-auth. A revoked user
// keeps a claim-bearing token until expiry. THEREFORE claims are NEVER
// the authorization source here: every Builder request re-reads the
// server-controlled entitlement doc (requireBuilderCurrent below).
// Claims, if added later, are a UX hint only. Revocation = set
// revokedAt in Firestore -> next request denied, stale token or not.
// Optional belt-and-braces: Admin SDK revokeRefreshTokens(uid) +
// auth_time vs tokensValidAfterTime check (needs live Firebase).
import { hashToken, InviteError, ROLES } from './invitations.mjs';

// db: Admin-SDK-shaped { doc(path), runTransaction(fn) }.
// In Cloudflare Worker production this adapter is implemented over
// Firestore REST :commit with service credentials (Phase 1 task);
// transaction semantics below are the contract either way.
export async function redeemInvitationTransactional(db, token, { uid, isAnonymous = false, now = Date.now() } = {}) {
  if (!uid) throw new InviteError('invite/no-user', 'Sign-in required', 401);
  if (isAnonymous) throw new InviteError('invite/anonymous', 'Guests cannot hold Builder entitlement');
  if (typeof token !== 'string' || token.length < 20) throw new InviteError('invite/invalid', 'Invalid invitation');
  const hash = await hashToken(token);
  const inviteRef = db.doc(`platform/invitations/${hash}`);
  const entRef = db.doc(`platform/entitlements/${uid}`);
  // Atomic: read invite + entitlement, validate, write both. Firestore
  // retries the transaction on contention; the loser re-reads
  // status='redeemed' and is rejected. Closes double-redeem race that
  // the sequential logic version in invitations.mjs cannot.
  return db.runTransaction(async (tx) => {
    const inviteSnap = await tx.get(inviteRef);
    if (!inviteSnap.exists) throw new InviteError('invite/invalid', 'Invalid invitation');
    const rec = inviteSnap.data();
    if (rec.status === 'revoked' || rec.revokedAt) throw new InviteError('invite/revoked', 'Invitation revoked');
    if (rec.status === 'redeemed' || rec.redeemedBy) throw new InviteError('invite/reused', 'Invitation already used');
    if (now > rec.expiresAt) throw new InviteError('invite/expired', 'Invitation expired');
    const entSnap = await tx.get(entRef);
    if (entSnap.exists && !entSnap.data().revokedAt &&
        [ROLES.OWNER, ROLES.BUILDER_MEMBER].includes(entSnap.data().role))
      throw new InviteError('invite/already-entitled', 'Already has Builder access', 409);
    const entitlement = { uid, role: rec.role, grantedAt: now,
      grantedVia: 'invitation', invitationHash: hash, revokedAt: null };
    tx.update(inviteRef, { status: 'redeemed', redeemedBy: uid, redeemedAt: now });
    tx.set(entRef, entitlement);
    return entitlement;
  });
}

// Current-server-authorization gate: ignores any role claim in the token.
export async function requireBuilderCurrent(db, auth) {
  if (!auth?.uid) throw new InviteError('builder/unauthenticated', 'Sign-in required', 401);
  if (auth.isAnonymous) throw new InviteError('builder/anonymous', 'Builder requires a real account');
  const snap = await db.doc(`platform/entitlements/${auth.uid}`).get();
  const ent = snap.exists ? snap.data() : null;
  if (!ent || ent.revokedAt || ![ROLES.OWNER, ROLES.BUILDER_MEMBER].includes(ent.role))
    throw new InviteError('builder/not-entitled', 'Builder is invitation-only');
  return ent;
}
