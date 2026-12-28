// Firebase ID-token verification (offline-prepared, NOT deployed).
// Verifies RS256 signature + iss/aud/exp/iat/auth_time/sub per Firebase
// third-party verification spec. Works in Workers and Node 20+.
// KEYS: Firebase docs point to x509 certs at
//   https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com
// (kid -> PEM map, NOT JWKS; used by Admin SDK). Google ALSO publishes the
// same securetoken signing keys as a real JWKS at
//   https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com
// which is what this module consumes (WebCrypto importKey('jwk')). Both
// endpoints serve the same rotating key set; kid must match. Live check of
// endpoint equivalence + a real token is still required (Phase 0).

const b64urlToBytes = (s) => {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const b64urlToJson = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

export class AuthError extends Error {
  constructor(code, message) { super(message); this.code = code; this.status = 401; }
}

export async function verifyIdToken(token, { projectId, jwks, nowSec = Math.floor(Date.now() / 1000), clockSkewSec = 60 } = {}) {
  if (!projectId) throw new AuthError('auth/not-configured', 'projectId required');
  if (typeof token !== 'string') throw new AuthError('auth/missing-token', 'Bearer token required');
  const parts = token.split('.');
  if (parts.length !== 3) throw new AuthError('auth/malformed', 'Malformed JWT');
  let header, payload;
  try { header = b64urlToJson(parts[0]); payload = b64urlToJson(parts[1]); }
  catch { throw new AuthError('auth/malformed', 'Undecodable JWT'); }
  if (header.alg !== 'RS256') throw new AuthError('auth/bad-alg', `alg ${header.alg} not allowed`);
  if (!header.kid) throw new AuthError('auth/no-kid', 'Missing kid');
  const jwk = (jwks?.keys || []).find((k) => k.kid === header.kid);
  if (!jwk) throw new AuthError('auth/unknown-kid', 'Unknown signing key');
  const key = await crypto.subtle.importKey('jwk', jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key,
    b64urlToBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new AuthError('auth/bad-signature', 'Signature verification failed');
  // Firebase claim checks (per Firebase Admin SDK spec)
  if (payload.iss !== `https://securetoken.google.com/${projectId}`)
    throw new AuthError('auth/bad-issuer', 'Invalid issuer');
  if (payload.aud !== projectId) throw new AuthError('auth/bad-audience', 'Invalid audience');
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!num(payload.exp) || payload.exp < nowSec - clockSkewSec)
    throw new AuthError('auth/expired', 'Token expired');
  if (!num(payload.iat) || payload.iat > nowSec + clockSkewSec)
    throw new AuthError('auth/not-yet-valid', 'Token issued in future');
  // auth_time is REQUIRED by Firebase spec and must be in the past.
  // (Added in second review: previously unchecked — a token without
  // auth_time is not a Firebase ID token.)
  if (!num(payload.auth_time) || payload.auth_time > nowSec + clockSkewSec)
    throw new AuthError('auth/bad-auth-time', 'Missing or future auth_time');
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128)
    throw new AuthError('auth/no-subject', 'Missing subject');
  if (payload.user_id !== undefined && payload.user_id !== payload.sub)
    throw new AuthError('auth/subject-mismatch', 'user_id does not match sub');
  return {
    uid: payload.sub,
    email: payload.email || null,
    emailVerified: !!payload.email_verified,
    // Anonymous (guest) sign-in: firebase.sign_in_provider === 'anonymous'
    provider: payload.firebase?.sign_in_provider || null,
    isAnonymous: payload.firebase?.sign_in_provider === 'anonymous',
    claims: payload,
  };
}

export function bearerToken(request) {
  const h = request.headers.get('Authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

// JWKS fetcher with cache (production use; tests inject jwks directly).
let jwksCache = { keys: null, expires: 0 };
export async function fetchJwks(fetchImpl = fetch, { forceRefresh = false } = {}) {
  if (!forceRefresh && jwksCache.keys && Date.now() < jwksCache.expires) return jwksCache.keys;
  const res = await fetchImpl('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
  if (!res.ok) throw new AuthError('auth/jwks-unavailable', 'Could not fetch signing keys');
  const jwks = await res.json();
  const cc = res.headers.get('cache-control') || '';
  const maxAge = Number(cc.match(/max-age=(\d+)/)?.[1] || 3600);
  jwksCache = { keys: jwks, expires: Date.now() + maxAge * 1000 };
  return jwks;
}

// Verify with one forced JWKS refresh on unknown kid (key rotation).
// Previously the cache could reject valid tokens until max-age expiry.
export async function verifyIdTokenWithRefresh(token, { projectId, fetchImpl = fetch, jwksProvider } = {}) {
  const get = jwksProvider || ((force) => fetchJwks(fetchImpl, { forceRefresh: force }));
  try {
    return await verifyIdToken(token, { projectId, jwks: await get(false) });
  } catch (e) {
    if (e.code !== 'auth/unknown-kid') throw e;
    return verifyIdToken(token, { projectId, jwks: await get(true) });
  }
}
