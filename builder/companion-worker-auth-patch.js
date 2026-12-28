// PREPARED PATCH for Companion worker — NOT applied to worker.js.
// Purpose: add Firebase ID-token verification to Companion /chat + /tts
// with verify-then-enforce rollout. Companion SYSTEM_PROMPT, crisis
// check, context sanitization, and voice behavior are UNCHANGED.
//
// Integration (when Brittany approves + Firebase is configured):
//   1. Client sends Authorization: Bearer <Firebase ID token>.
//      Guest flow: anonymous sign-in also yields a valid ID token.
//   2. In worker fetch(), before handleChat/handleTts:
//        const gate = await companionAuthGate(request, env);
//        if (gate.response) return gate.response;
//   3. Env: FIREBASE_PROJECT_ID, AUTH_MODE = off | log | enforce
//      - off: current behavior (Origin + rate limit only)
//      - log: verify, log result code only (never token/content), allow
//      - enforce: reject 401 on missing/invalid token
//   4. Rollout: off -> log (watch failure rate) -> enforce.
//      Rollback: set AUTH_MODE=off (no redeploy of logic needed if env-driven).
import { verifyIdTokenWithRefresh, bearerToken, fetchJwks } from './src/auth.mjs';

export async function companionAuthGate(request, env, { jwksProvider = fetchJwks } = {}) {
  const mode = env?.AUTH_MODE || 'off';
  if (mode === 'off') return { auth: null, response: null };
  try {
    const auth = await verifyIdTokenWithRefresh(bearerToken(request),
      { projectId: env.FIREBASE_PROJECT_ID, jwksProvider }); // key-rotation refresh
    return { auth, response: null };
  } catch (e) {
    if (mode === 'log') {
      // Log code only. Never log token, message, or memory context.
      console.log(JSON.stringify({ event: 'companion_auth', result: 'fail', code: e.code }));
      return { auth: null, response: null };
    }
    return { auth: null, response: new Response(
      JSON.stringify({ error: 'Sign-in required', code: e.code }),
      { status: 401, headers: { 'Content-Type': 'application/json' } }) };
  }
}
