# Aura Dual-Experience — Offline Implementation Report (Phase 0/1 Prep)

**Boundaries honored:** nothing deployed, no rules published, no production
modified, no credentials requested, memory logging NOT activated/pushed
(separate pending approval), Companion safety + SYSTEM_PROMPT unchanged,
Builder NOT merged into Companion worker, live `index.html`/`worker.js`
not modified in place. All new work in `builder-prep/`.

## 1. Repository assessment (evidence)
- Companion: single-file app (login gate, chat/journal/wall/resources/
  meditations), server-side 7-section SYSTEM_PROMPT in `../worker.js`
  (249 lines), sanitized memory context, crisis-first, warm voice.
- Worker auth weakness confirmed by inspection: Origin check (spoofable
  outside browsers) + in-memory IP rate limit (20/min); **no identity
  verification** — anyone can call it and spend model quota.
- Firebase/Firestore/Gemini: implemented in code, **not configured**
  (empty config), not connected, not verified end-to-end. Local mode live.
- Rules (`../firestore.rules`, 140 lines): least-privilege Companion
  paths, default deny, write-only reports. No roles/entitlements exist.
- Full review: `../AURA-ARCHITECTURE-REVIEW.md` (591 lines).

## 2. Proposed file changes (future, approval-gated)
| Change | Where | Phase |
|---|---|---|
| Client sends ID token; worker AUTH_MODE gate | index.html + worker.js via prepared patch | 1a |
| Publish separation rules | firestore.rules.draft → Firebase | 1b |
| Deploy separate Builder worker | builder-worker.js → Cloudflare | 1b |
| Firestore store adapter (transactional redeem) | builder-worker.js TODO | 1b |
| Account deletion extends to platform/builder | index.html | 1b gap |
| Builder UI + chat model routing | new frontend | 2 |

## 3. New source files (this package)
- `src/auth.mjs` — Firebase ID-token verification (RS256/JWKS,
  iss/aud/exp/iat/sub, anonymous detection, JWKS cache).
- `src/invitations.mjs` — hashed single-use expiring revocable invites,
  roles OWNER/BUILDER_MEMBER/COMPANION_MEMBER, requireBuilder/Owner gates.
- `src/isolation.mjs` — context allowlists rejecting cross-experience
  fields, project access, audit hash chain.
- `src/builder-prompt.mjs` + `BUILDER_SYSTEM_PROMPT.md` — Learn+Pro,
  governance, approval gates, crisis redirect, no Companion access.
- `builder-worker.js` — separate skeleton: gated ping/me/invite/redeem,
  chat stub 501, fails closed when unconfigured.
- `companion-worker-auth-patch.js` — verify-then-enforce gate (off/log/
  enforce), prepared only.
- `firestore.rules.draft` — Companion preserved + platform/builder
  separation, server-only entitlements/invitations/audit. NOT published.
- `agents/AGENT-SPECS.md` — Orchestrator + Architect/Coding/Debug/
  Security/Testing/Learning specs with shared contracts.
- `docs/DATA-MODEL-AND-API.md`, `docs/DEPLOYMENT-AND-ROLLBACK.md`.

## 4. Automated test results (actually executed)
`node --test` (Node 24, zero deps): **23 pass, 0 fail, 1 skipped.**
Covered: auth validation (valid/anonymous/expired/aud/iss/tamper/alg-none/
malformed), invitation hash-only storage, reuse, expiry, revocation,
anonymous denial, revoked entitlement, unauthorized Builder access
(401/403/200 through worker handler), chat stub gate + cross-context
rejection, context isolation both directions, cross-user project access,
audit chain verify + tamper detection, secret-exposure scan,
prompt/worker separation grep. Syntax: all JS files `node --check` OK.

**Not run (requires infra):** Firestore emulator rules suite
(`tests/firestore-rules.emulator.test.mjs`, 1 skipped placeholder with
planned cases), live JWKS/Firebase token, transactional redeem race,
deployed-worker tests, Sage tests 10–13 (repo/execution/deploy — Phase 5).

## 5. Gaps / dependencies / manual setup
External: Firebase project, published rules, Cloudflare workers + secrets,
service credentials, model provider decision, sandbox (Phase 5).
Code gaps: production Firestore store adapter + transactional redeem,
OWNER bootstrap procedure execution, deletion extension, Builder UI/chat.
Brittany taps unchanged (SETUP.md) + OWNER bootstrap; memory push separate.

## 6. Safest next step
Phase 0 Companion backend live → 1a AUTH_MODE log→enforce → 1b rules +
Builder skeleton + one test invite, gated on Sage tests 1–5, 8, 9, 14.
Rollback per docs/DEPLOYMENT-AND-ROLLBACK.md. **Awaiting Brittany+Sage
approval. No production changes made.**
