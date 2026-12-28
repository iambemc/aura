# Deployment Requirements + Rollback (nothing deployed in this phase)

## External dependencies (all currently missing — Brittany/Sage approval + setup)
1. Firebase project (Spark free): Auth (anonymous + email/password),
   Firestore production mode, web config. Owner bootstrap: first OWNER
   entitlement written manually in console/Admin SDK, once.
2. Firestore rules: publish `firestore.rules.draft` only after emulator
   tests pass; Companion behavior regression-checked first.
3. Cloudflare: Companion worker (existing package) + NEW separate Builder
   worker; secrets via `wrangler secret put` (GEMINI_API_KEY,
   BUILDER_MODEL_API_KEY, service credentials) — never in repo/chat.
4. Service credentials for worker→Firestore (entitlements/invitations/
   audit/agentRuns server writes) with least-privilege IAM.
5. Builder model provider decision (Gemini vs other) + budget caps.
6. Execution sandbox vendor (Phase 5 only; not Phase 1).

## Manual setup remaining (Brittany taps, unchanged from SETUP.md + additions)
Firebase project/config paste, Auth/Firestore enable, rules publish,
Gemini key, Cloudflare deploy + secrets, config paste, 4-point test —
then: OWNER bootstrap, Builder worker deploy, AUTH_MODE log→enforce.
Memory-logging push remains a SEPARATE pending approval; not part of this.

## Deployment sequence (Phase 0 → 1, safest)
0. Companion backend live per SETUP.md; verify journal/wall/chat/988.
1a. Companion worker AUTH_MODE=log → watch failure codes → enforce.
1b. Publish separation rules (emulator-tested); deploy Builder worker
    skeleton (ping/me/invite/redeem; chat stub); OWNER bootstrap;
    invite one test member; run Sage tests 1–5, 8, 9, 14 against live.
Gate: no Builder chat (Phase 2) until isolation tests pass live.

## Rollback
- Builder worker: undeploy/disable route — Companion unaffected (separate
  worker, separate prompt, separate data subtree).
- Auth gate: AUTH_MODE=off restores prior Companion behavior instantly.
- Rules: republish previous `../firestore.rules` (Companion-only).
- Entitlements: revoke (revokedAt) returns user to Companion-only;
  invitations revocable pre-redeem; audit chain preserved for review.
- Frontend: no Builder UI shipped in Phase 1, so nothing to roll back
  client-side. Memory behavior untouched throughout.
