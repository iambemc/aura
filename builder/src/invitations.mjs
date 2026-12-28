// Invitation-only Builder authorization (offline-prepared, NOT deployed).
// Tokens: 32 random bytes, base64url, shown once; only SHA-256 hash stored.
// Single-use, expiring, revocable. Roles: OWNER / BUILDER_MEMBER / COMPANION_MEMBER.
// Store is injected (Firestore in production, Map in tests).

export const ROLES = Object.freeze({ OWNER: 'OWNER', BUILDER_MEMBER: 'BUILDER_MEMBER', COMPANION_MEMBER: 'COMPANION_MEMBER' });

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export async function hashToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class InviteError extends Error {
  constructor(code, message, status = 403) { super(message); this.code = code; this.status = status; }
}

// store: { getInvite(hash), putInvite(hash, record), getEntitlement(uid), putEntitlement(uid, record) }
export const MAX_INVITE_TTL_MS = 30 * 24 * 3600 * 1000;
export async function createInvitation(store, { createdBy, role = ROLES.BUILDER_MEMBER, ttlMs = 7 * 24 * 3600 * 1000, now = Date.now() } = {}) {
  if (!Object.values(ROLES).includes(role) || role === ROLES.COMPANION_MEMBER)
    throw new InviteError('invite/bad-role', 'Invitations grant BUILDER_MEMBER or OWNER only', 400);
  if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_INVITE_TTL_MS)
    throw new InviteError('invite/bad-ttl', 'Invitation ttlMs must be within 30 days', 400);
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await hashToken(token);
  const record = { tokenHash: hash, role, createdBy, createdAt: now, expiresAt: now + ttlMs,
    status: 'pending', redeemedBy: null, redeemedAt: null, revokedAt: null };
  await store.putInvite(hash, record);
  return { token, record }; // token returned ONCE to admin; never stored/logged
}

export async function redeemInvitation(store, token, { uid, isAnonymous = false, now = Date.now() } = {}) {
  if (!uid) throw new InviteError('invite/no-user', 'Sign-in required', 401);
  if (isAnonymous) throw new InviteError('invite/anonymous', 'Guests cannot hold Builder entitlement');
  if (typeof token !== 'string' || token.length < 20) throw new InviteError('invite/invalid', 'Invalid invitation');
  const hash = await hashToken(token);
  const rec = await store.getInvite(hash);
  if (!rec) throw new InviteError('invite/invalid', 'Invalid invitation');
  if (rec.status === 'revoked' || rec.revokedAt) throw new InviteError('invite/revoked', 'Invitation revoked');
  if (rec.status === 'redeemed' || rec.redeemedBy) throw new InviteError('invite/reused', 'Invitation already used');
  if (rec.status === 'expired' || now > rec.expiresAt) throw new InviteError('invite/expired', 'Invitation expired');
  // NOTE production: redeem + entitlement write must be one Firestore
  // transaction to close the double-redeem race. This logic-level version
  // is sequential; see docs/API-CONTRACTS.md.
  rec.status = 'redeemed'; rec.redeemedBy = uid; rec.redeemedAt = now;
  await store.putInvite(hash, rec);
  const entitlement = { uid, role: rec.role, grantedAt: now, grantedVia: 'invitation',
    invitationHash: hash, revokedAt: null };
  await store.putEntitlement(uid, entitlement);
  return entitlement;
}

export async function revokeInvitation(store, tokenHash, { now = Date.now() } = {}) {
  const rec = await store.getInvite(tokenHash);
  if (!rec) throw new InviteError('invite/invalid', 'Invalid invitation', 404);
  rec.status = 'revoked'; rec.revokedAt = now;
  await store.putInvite(tokenHash, rec);
  return rec;
}

// Owner action: expire a pending invitation immediately (by token hash;
// the raw token is never needed or stored).
export async function expireInvitation(store, tokenHash, { now = Date.now() } = {}) {
  const rec = await store.getInvite(tokenHash);
  if (!rec) throw new InviteError('invite/invalid', 'Invalid invitation', 404);
  if (rec.status === 'redeemed' || rec.redeemedBy)
    throw new InviteError('invite/reused', 'Invitation already used', 409);
  rec.status = 'expired'; rec.expiresAt = Math.min(rec.expiresAt, now);
  await store.putInvite(tokenHash, rec);
  return rec;
}

export function validateAllowedModes(allowedModes) {
  if (allowedModes === undefined || allowedModes === null) return null;
  if (!Array.isArray(allowedModes) || !allowedModes.length
      || allowedModes.some((m) => !['learn', 'pro'].includes(m)))
    throw new InviteError('entitlement/bad-modes', 'allowedModes must be a non-empty subset of [learn, pro]', 400);
  return [...new Set(allowedModes)];
}

// Owner action: grant (or re-grant) an entitlement directly. Server-side
// only; caller must have passed requireOwner. allowedModes optionally
// restricts Learn/Pro server-side (null = both modes).
export async function grantEntitlement(store, uid, { role = ROLES.BUILDER_MEMBER,
  allowedModes, grantedBy, now = Date.now() } = {}) {
  if (!uid || typeof uid !== 'string' || uid.length > 128)
    throw new InviteError('entitlement/bad-uid', 'uid required', 400);
  if (![ROLES.OWNER, ROLES.BUILDER_MEMBER].includes(role))
    throw new InviteError('entitlement/bad-role', 'Role must be OWNER or BUILDER_MEMBER', 400);
  const entitlement = { uid, role, grantedAt: now, grantedVia: 'owner-grant',
    grantedBy: grantedBy || null, allowedModes: validateAllowedModes(allowedModes),
    revokedAt: null };
  await store.putEntitlement(uid, entitlement);
  return entitlement;
}

export async function revokeEntitlement(store, uid, { now = Date.now() } = {}) {
  const ent = await store.getEntitlement(uid);
  if (!ent) throw new InviteError('entitlement/none', 'No entitlement', 404);
  ent.revokedAt = now;
  await store.putEntitlement(uid, ent);
  return ent;
}

// Server-side gate. Frontend hiding is NOT authorization — call this on
// every Builder request, after verifyIdToken.
export async function requireBuilder(store, auth) {
  if (!auth?.uid) throw new InviteError('builder/unauthenticated', 'Sign-in required', 401);
  if (auth.isAnonymous) throw new InviteError('builder/anonymous', 'Builder requires a real account');
  const ent = await store.getEntitlement(auth.uid);
  if (!ent || ent.revokedAt || ![ROLES.OWNER, ROLES.BUILDER_MEMBER].includes(ent.role))
    throw new InviteError('builder/not-entitled', 'Builder is invitation-only');
  return ent;
}
export async function requireOwner(store, auth) {
  const ent = await requireBuilder(store, auth);
  if (ent.role !== ROLES.OWNER) throw new InviteError('builder/not-owner', 'Owner only');
  return ent;
}

// In-memory store for tests / local dev only.
export function memoryStore() {
  const invites = new Map(), ents = new Map();
  return {
    invites, ents,
    async getInvite(h) { return invites.get(h) || null; },
    async putInvite(h, r) { invites.set(h, { ...r }); },
    async getEntitlement(uid) { return ents.get(uid) || null; },
    async putEntitlement(uid, r) { ents.set(uid, { ...r }); },
    async listInvites() { return [...invites.values()].map((r) => ({ ...r })); },
    async listEntitlements() { return [...ents.values()].map((r) => ({ ...r })); },
  };
}
