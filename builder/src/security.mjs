// Secret redaction, rate limiting, error envelope (offline prep).
const SECRET_PATTERNS = [
  [/Bearer\s+[A-Za-z0-9._\-]{10,}/g, 'Bearer [REDACTED]'],
  [/AIza[0-9A-Za-z_\-]{20,}/g, '[REDACTED_GOOGLE_KEY]'],
  [/sk-[A-Za-z0-9_\-]{16,}/g, '[REDACTED_API_KEY]'],
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, '[REDACTED_GITHUB_TOKEN]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]'],
  [/((?:api[_-]?key|secret|password|token|credential)\s*[:=]\s*)[^\s"',}]+/gi, '$1[REDACTED]'],
  [/\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b/g, '[REDACTED_JWT]'],
];
export function redactSecrets(input) {
  if (typeof input !== 'string') return input;
  let out = input;
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out;
}
export function containsSecret(input) {
  return typeof input === 'string' && redactSecrets(input) !== input;
}
// Fixed-window limiter; production: Durable Object / KV-backed (documented).
export function makeRateLimiter({ limit = 60, windowMs = 60000, now = () => Date.now() } = {}) {
  const buckets = new Map();
  return {
    check(key) {
      const t = now(); const b = buckets.get(key);
      if (!b || t - b.start >= windowMs) { buckets.set(key, { start: t, count: 1 }); return { ok: true, remaining: limit - 1 }; }
      b.count++;
      return b.count <= limit ? { ok: true, remaining: limit - b.count }
        : { ok: false, retryAfterMs: windowMs - (t - b.start) };
    },
    reset() { buckets.clear(); },
  };
}
export function errorEnvelope(e) {
  const status = e?.status || 500;
  return { status, body: { error: redactSecrets(String(e?.message || 'Internal error')),
    code: e?.code || 'internal', ...(status === 429 && e.retryAfterMs ? { retryAfterMs: e.retryAfterMs } : {}) } };
}
export class HttpError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
