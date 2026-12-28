// Aura Companion chat client -> Companion worker proxy contract.
// POST {baseUrl}/chat  { message, context: { memoryProfile, memoryLogTitles } }
//   Authorization: Bearer <Firebase ID token> when a token is available
//   (anonymous guest tokens count; the worker's AUTH_MODE decides).
// Response: JSON with reply text in `reply` (also accepts text/message/
// response) and optionally `crisis: true` + `resources`.
//
// Safety layering (SYSTEM_PROMPT / worker crisis behaviour untouched):
//  1. Client-side crisis pre-check: keyword match short-circuits locally
//     with 988/911 resources and NO network call, so help shows instantly
//     even offline. It is a keyword net, not a diagnosis — it can
//     over-trigger (e.g. discussing suicide prevention).
//  2. The server remains authoritative: every message that is sent is
//     crisis-checked again worker-side, and a server `crisis: true`
//     response is passed through even when the pre-check missed.
// Context is allowlisted to memory profile + memory log TITLES only
// (never journal content, never memory-log stories, never Builder fields).
import { HttpError, redactSecrets } from './security.mjs';
import { BUILDER_FIELDS } from './companion-features.mjs';

export const CRISIS_RESOURCES = Object.freeze([
  { name: '988 Suicide & Crisis Lifeline (US)', action: 'Call or text 988', detail: 'Free, confidential, 24/7' },
  { name: 'Crisis Text Line (US)', action: 'Text HOME to 741741', detail: 'Live counselor by text' },
  { name: 'Emergency', action: 'Call 911', detail: 'If you might act on these feelings' },
]);
export const CRISIS_RESPONSE =
  "I'm really glad you told me. You don't have to carry this alone — please " +
  'call or text 988 any time, day or night, to talk with a trained counselor. ' +
  'You can also text HOME to 741741. If you might act on these feelings, ' +
  "please call 911. I'm here with you too.";

const CRISIS_PATTERNS = [
  /\bsuicid\w*/i,
  /\bkill (myself|me)\b/i,
  /\bend (my life|it all)\b/i,
  /\bwant to die\b/i,
  /\bwish i (was|were) dead\b/i,
  /\b(hurt|harm) myself\b/i,
  /\bself[-\s]?harm\w*/i,
  /\bno reason to live\b/i,
  /\bbetter off dead\b/i,
  /\bdon'?t want to (live|be here anymore|exist)\b/i,
  /\bplan(ned|ning)? to (die|kill myself|end it)\b/i,
];
export function detectCrisis(text) {
  if (typeof text !== 'string' || !text) return { isCrisis: false };
  return { isCrisis: CRISIS_PATTERNS.some((re) => re.test(text)) };
}

// ----- context allowlist: memory profile + memory log titles only -----
const PROFILE_CONTEXT_FIELDS = ['lovedOneName', 'relationship', 'birthday',
  'passingDate', 'anniversary', 'supportPreferences', 'remember'];
const PROFILE_STRIP_FIELDS = ['importantDates', 'updatedAt', 'visibility', 'id'];
function rejectBuilderKeys(obj, label) {
  for (const k of Object.keys(obj || {}))
    if (BUILDER_FIELDS.includes(k))
      throw new HttpError('isolation/cross-context',
        `Companion ${label} must not contain Builder field ${k}`);
}
export function buildCompanionContext(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new HttpError('companion/bad-input', 'context must be an object');
  rejectBuilderKeys(input, 'context');
  for (const k of Object.keys(input))
    if (!['memoryProfile', 'memoryLog', 'memoryLogTitles'].includes(k))
      throw new HttpError('companion/unknown-field',
        `Companion chat context allows only memoryProfile + memory log titles; got ${k}`);
  const context = {};
  if (input.memoryProfile) {
    rejectBuilderKeys(input.memoryProfile, 'memory profile');
    for (const k of Object.keys(input.memoryProfile))
      if (![...PROFILE_CONTEXT_FIELDS, ...PROFILE_STRIP_FIELDS].includes(k))
        throw new HttpError('companion/unknown-field', `Unknown memory profile field: ${k}`);
    const profile = {};
    for (const f of PROFILE_CONTEXT_FIELDS)
      if (input.memoryProfile[f] !== undefined && input.memoryProfile[f] !== '')
        profile[f] = structuredClone(input.memoryProfile[f]);
    // Important dates travel as label+date only (no notes).
    const dates = (input.memoryProfile.importantDates || [])
      .slice(0, 50).map((d) => ({ label: String(d.label || '').slice(0, 120),
        date: d.date, ...(d.kind ? { kind: d.kind } : {}) }));
    if (dates.length) profile.importantDates = dates;
    if (Object.keys(profile).length) context.memoryProfile = profile;
  }
  let titles = [];
  if (Array.isArray(input.memoryLogTitles)) titles = input.memoryLogTitles;
  else if (Array.isArray(input.memoryLog))
    titles = input.memoryLog.map((e) => (typeof e === 'string' ? e : e?.title));
  titles = titles.filter((t) => typeof t === 'string' && t.trim())
    .slice(0, 50).map((t) => t.slice(0, 300));
  if (titles.length) context.memoryLogTitles = titles;
  return context;
}

export class CompanionClientError extends HttpError {}

export function createCompanionClient({ baseUrl, fetchImpl = fetch, getIdToken, token } = {}) {
  if (!baseUrl || typeof baseUrl !== 'string')
    throw new CompanionClientError('companion/no-base-url', 'Worker baseUrl required', 500);
  let parsed;
  try { parsed = new URL(baseUrl); } catch {
    throw new CompanionClientError('companion/bad-base-url', 'Worker baseUrl must be a URL', 500);
  }
  if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(parsed.hostname))
    throw new CompanionClientError('companion/bad-base-url', 'Worker baseUrl must be https', 500);
  const root = baseUrl.replace(/\/+$/, '');

  async function sendChat(input = {}) {
    rejectBuilderKeys(input, 'chat request');
    for (const k of Object.keys(input))
      if (!['message', 'context', 'memoryProfile', 'memoryLog', 'memoryLogTitles', 'history', 'signal'].includes(k))
        throw new CompanionClientError('companion/unknown-field', `Unknown chat field: ${k}`);
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    if (!message) throw new CompanionClientError('companion/empty', 'Message required');
    if (message.length > 8000)
      throw new CompanionClientError('companion/too-long', 'Message exceeds 8000 characters');

    // 1) Client crisis pre-check short-circuits before any network call.
    if (detectCrisis(message).isCrisis)
      return { reply: CRISIS_RESPONSE, crisis: true, source: 'client-precheck',
        resources: CRISIS_RESOURCES };

    const context = buildCompanionContext(input.context ?? {
      memoryProfile: input.memoryProfile, memoryLog: input.memoryLog,
      memoryLogTitles: input.memoryLogTitles });
    const body = { message, context };
    if (input.history !== undefined) {
      if (!Array.isArray(input.history))
        throw new CompanionClientError('companion/bad-input', 'history must be an array');
      body.history = input.history.slice(-20).map((h) => {
        if (!['user', 'assistant'].includes(h?.role) || typeof h?.content !== 'string')
          throw new CompanionClientError('companion/bad-input', 'history entries need role user|assistant + content');
        return { role: h.role, content: h.content.slice(0, 4000) };
      });
    }

    let idToken = token ?? null;
    if (getIdToken) {
      try { idToken = await getIdToken(); }
      catch { throw new CompanionClientError('companion/auth', 'Could not get sign-in token', 401); }
    }
    let res;
    try {
      res = await fetchImpl(`${root}/chat`, { method: 'POST',
        headers: { 'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}) },
        body: JSON.stringify(body), signal: input.signal });
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      throw new CompanionClientError('companion/network',
        'Could not reach Aura Companion. Check your connection and try again.', 503);
    }
    let data = null;
    try { data = await res.json(); } catch { /* handled below */ }
    if (!res.ok)
      throw new CompanionClientError(data?.code || 'companion/worker-error',
        redactSecrets(String(data?.error || `Companion worker error (${res.status})`)), res.status);
    const reply = data?.reply ?? data?.text ?? data?.message ?? data?.response;
    if (typeof reply !== 'string' || !reply)
      throw new CompanionClientError('companion/bad-response',
        'Companion worker returned no reply', 502);
    // 2) Server is authoritative on crisis, including cases pre-check missed.
    const crisis = data.crisis === true || data.safety?.crisis === true;
    return { reply, crisis, source: 'server',
      ...(crisis ? { resources: Array.isArray(data.resources) ? data.resources : CRISIS_RESOURCES } : {}) };
  }
  return { sendChat, baseUrl: root };
}

// One-shot convenience wrapper.
export const sendCompanionChat = ({ baseUrl, fetchImpl, getIdToken, token, ...input }) =>
  createCompanionClient({ baseUrl, fetchImpl, getIdToken, token }).sendChat(input);
