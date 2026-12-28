// Aura Builder private activation phrase.
//
// SECURITY: The activation phrase is a discreet doorway, NOT a credential.
// Knowing or typing it must never grant Builder access by itself. Every
// activation triggers a server-side authentication + Builder entitlement
// check (see checkBuilderAuthorization / builder worker GET /builder/me,
// which re-reads the server entitlement record per request; stale token
// claims are never trusted). Fail closed: any error, missing token, or
// non-Builder role stays in Companion with a generic response and no
// Builder exposure or authorization details.
//
// The phrase is intercepted BEFORE the Companion send path: it is never
// sent to the Companion AI and never saved to Companion conversation
// history, journal entries, or memory logs. Companion and Builder
// histories/prompts/memory remain fully separate; switching modes
// preserves both conversations.
export const DEFAULT_ACTIVATION_PHRASE = 'Scanista';
export const GENERIC_COMPANION_RESPONSE =
  "I'm here with you. Take your time — what's on your heart right now?";
export const BUILDER_ROLES = ['OWNER', 'BUILDER_MEMBER'];

export function normalizePhrase(input) {
  if (typeof input !== 'string') return '';
  // Trim, collapse internal whitespace, drop terminal punctuation a voice
  // transcript commonly appends ("Scanista."), case-insensitive compare.
  return input.trim().replace(/\s+/g, ' ').replace(/[.!?]+$/, '').trim().toLowerCase();
}

export function isActivationPhrase(input, { phrase = DEFAULT_ACTIVATION_PHRASE } = {}) {
  const target = normalizePhrase(phrase);
  return target.length > 0 && normalizePhrase(input) === target;
}

// Real server-side check against the Builder worker. The worker verifies
// the Firebase ID token and re-reads the entitlement record server-side;
// this client helper only interprets its answer and fails closed.
export async function checkBuilderAuthorization({ fetchFn, baseUrl = '', getIdToken } = {}) {
  try {
    if (typeof fetchFn !== 'function' || typeof getIdToken !== 'function')
      return { authorized: false, role: null, reason: 'not-configured' };
    const token = await getIdToken();
    if (!token) return { authorized: false, role: null, reason: 'unauthenticated' };
    const res = await fetchFn(`${baseUrl}/builder/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res || !res.ok) return { authorized: false, role: null, reason: 'check-failed' };
    const body = await res.json();
    const authorized = BUILDER_ROLES.includes(body?.role);
    return { authorized, role: authorized ? body.role : null,
      reason: authorized ? 'entitled' : 'not-entitled' };
  } catch {
    return { authorized: false, role: null, reason: 'check-failed' }; // fail closed
  }
}

// Mode session: owns the two separate histories so activation, return,
// and cross-contamination rules are testable without a browser.
// checkAuthorization: async () => ({ authorized, role }) — in production
// this is checkBuilderAuthorization against the worker; in previews a
// clearly-labeled mock. Owner may reconfigure the phrase at runtime.
export function createModeSession({ phrase = DEFAULT_ACTIVATION_PHRASE, checkAuthorization } = {}) {
  if (typeof checkAuthorization !== 'function')
    throw new Error('checkAuthorization (server-side entitlement check) is required');
  const session = {
    mode: 'companion',
    phrase,
    companionHistory: [], // {role, content} — activation phrase never lands here
    builderHistory: [],
    journalEntries: [],
    memoryLog: [],
    setPhrase(next) { // owner-configurable; still never a credential
      if (!normalizePhrase(next)) throw new Error('activation phrase must be non-empty');
      session.phrase = String(next).trim();
    },
    async submitCompanion(text, { source = 'text' } = {}) {
      if (source !== 'text' && source !== 'voice')
        throw new Error("source must be 'text' or 'voice'");
      if (isActivationPhrase(text, { phrase: session.phrase })) {
        // Intercept: do not send to Companion AI, do not save anywhere.
        let result;
        try { result = await checkAuthorization(); }
        catch { result = { authorized: false }; } // fail closed
        if (result?.authorized === true) {
          session.mode = 'builder';
          return { activated: true, authorized: true, mode: 'builder', source };
        }
        // Unauthorized / failed auth: stay, generic, no Builder details.
        return { activated: true, authorized: false, mode: 'companion', source,
          response: GENERIC_COMPANION_RESPONSE };
      }
      session.companionHistory.push({ role: 'user', content: String(text) });
      return { activated: false, mode: 'companion', source };
    },
    submitBuilder(text) {
      if (session.mode !== 'builder')
        return { accepted: false, mode: session.mode }; // ordinary users: no access
      session.builderHistory.push({ role: 'user', content: String(text) });
      return { accepted: true, mode: 'builder' };
    },
    returnToCompanion() { // discreet; both conversations preserved
      session.mode = 'companion';
      return { mode: 'companion',
        companionMessages: session.companionHistory.length,
        builderMessages: session.builderHistory.length };
    },
  };
  return session;
}
