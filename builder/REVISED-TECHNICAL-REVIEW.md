# Aura Builder-Prep — Revised Technical Review (Second Review)
2026-12-27. Read-only on production. Nothing deployed/published/modified
outside `builder-prep/`. Companion prompt/safety untouched. Memory
logging not activated/pushed (separate pending approval).

## Verdict
Preparation approved in principle remains sound, with 4 real defects
found and fixed in builder-prep during this review. Phase 1 must NOT
be authorized until §8 items complete — chiefly live Firebase
verification and actually-executed emulator rules tests.

## 1. Firebase authentication (src/auth.mjs)
- Signing: Firebase ID tokens are RS256, `kid` header selects key.
  Firebase docs point to x509 certs:
  `https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com`
  (kid→PEM map, NOT JWKS; Admin SDK uses this). Google also publishes
  the same securetoken keys as real JWKS at
  `https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com`,
  which this module consumes via WebCrypto `importKey('jwk')`.
  Implementation is compatible in principle; endpoint equivalence and
  a real token remain UNVERIFIED live.
- Checks present: alg=RS256 only (alg-none rejected), kid required,
  signature, iss=`https://securetoken.google.com/<projectId>`,
  aud=projectId, exp future, iat past, sub non-empty ≤128,
  anonymous via `firebase.sign_in_provider==='anonymous'`.
- DEFECT FOUND+FIXED: `auth_time` was unchecked (Firebase requires it,
  in the past). Now required. Also `user_id` must equal `sub` if present;
  finite-number checks. Test signer updated to real claim shape.
- DEFECT FOUND+FIXED: JWKS cache never refreshed on unknown kid —
  key rotation would reject valid tokens until max-age. Added
  `verifyIdTokenWithRefresh` (one forced refresh). Workers don't call
  it yet — wiring is Phase 1.
- Still requires live verification: real token from Brittany's project,
  JWKS vs x509 kid equivalence, clock skew in Workers, anonymous +
  email/password claim shapes, revocation (`checkRevoked` equivalent —
  NOT implemented; revoked refresh tokens still yield valid ID tokens
  until exp ≤1h).

## 2. Invitation authorization
- Stale custom claims: claims live in the token ≤1h, refresh only on
  `getIdToken(true)`. Design correctly never uses claims: entitlement
  doc is source of truth, re-read every request
  (`requireBuilder` / new `requireBuilderCurrent`). Test proves a
  stale OWNER claim with revoked server entitlement is denied.
  If claims are added later: UX hint only + client force-refresh after
  redeem/revoke; optional Admin `revokeRefreshTokens` (live-only).
- Revoked access: checked against current server doc on every Builder
  request; denial effective next request. Proven locally.
- Transactional redemption: sequential version had double-redeem race.
  Added `src/firestore-store.mjs` `redeemInvitationTransactional`
  (Admin-shaped `runTransaction`: read invite+entitlement, validate,
  write both atomically). Local fake-Firestore concurrency test:
  exactly one of two concurrent redeems wins. Production adapter over
  Firestore REST `:commit` with service credentials NOT built —
  Phase 1 implementation task. Real transaction contention untested.

## 3. Firestore rules (firestore.rules.draft, 132→~145 lines)
Line review: Companion paths preserved (journal/memory owner-only,
wall hearts +1, reports write-only, default deny). Platform:
entitlements/invitations/audit server-only writes; audit read
OWNER-only; invitations never client-readable. Builder: `isBuilder()`
requires non-anonymous + live entitlement doc (revokedAt null, role
allowlist) — rules-level revocation works independent of claims.
- DEFECT FOUND+FIXED: project `update` was field-unrestricted (owner
  could inject arbitrary/companion fields, unvalidated shareUids).
  Now allowlisted + shareUids list ≤20 + name bound. Conversations
  write similarly allowlisted. shareUids missing-field read guarded.
- Remaining concerns: `entitlement()` get() called repeatedly per
  request (read cost/quota; cache via claims later, carefully);
  conversations owner-only (shares can't read — product decision);
  no rate/size limits on reports create (spam); memoryProfile fields
  mostly unvalidated types.
- Emulator tests: rewritten executable
  (`tests/firestore-rules.emulator.test.mjs`, 8 cases,
  @firebase/rules-unit-testing; `package.json` added).
  **NOT RUN — no firebase-tools/Java in this environment (verified).
  These are NOT passed.** Run command in file header.

## 4. Audit integrity (src/isolation.mjs)
- DEFECT DEMONSTRATED: concurrent `appendAudit` forks the hash chain
  (same prevHash read before push). Test asserts fork + serialized
  `makeAuditQueue` fixes it locally. Production needs single-writer
  queue or Firestore transaction on head-pointer doc — not built.
- Privileged modification: Admin SDK/console bypass rules and CAN
  rewrite records and recompute the whole chain. Chain is
  tamper-evident vs outsiders, NOT tamper-proof vs insiders.
  Limitations: no external anchoring, no signatures, timestamps
  self-asserted. Mitigation path: periodic head-hash anchoring
  (e.g. commit to repo/email), least-privilege service accounts,
  separate audit project. None implemented.

## 5. Worker authentication
- AUTH_MODE=log: logs only `{event,result,code}` — test captures
  console and proves token string absent, keys exactly those three.
  Success path logs nothing (consider code-only success counter).
- Builder fail-closed: tests prove store error, JWKS error, missing
  projectId all deny (≥400/401); default export 503 unconfigured;
  every route authenticated before routing logic; chat stub gated.
- Companion guest compatibility: anonymous ID token passes enforce
  (test). BUT client currently sends no token — enforce before client
  update would lock out everyone incl. guests. Sequence: client token
  send → log mode watch → enforce. Rollback AUTH_MODE=off.

## 6. Test coverage — actual results 2026-12-27
Command: `node --test tests/builder-prep.test.mjs tests/review.test.mjs
tests/firestore-rules.emulator.test.mjs` → **31 pass, 0 fail, 8 skipped**.
- Mocked/local (executed): builder-prep.test.mjs 23 tests (auth 8,
  invitations/entitlement 7, worker gate 2, isolation/project 3,
  audit 1, secrets/separation grep 2) + review.test.mjs 8 tests
  (auth_time, user_id, kid refresh, tx double-redeem, stale claims,
  audit concurrency, AUTH_MODE hygiene+guest, fail-closed).
  All use locally generated RSA keys / fake Firestore — logic proof,
  NOT Firebase proof.
- Emulator (NOT RUN): 8 rules tests, skipped with explicit reason.
- Live integration: none. No real Firebase, JWKS fetch, Cloudflare,
  or deployed endpoint has been exercised.

## 7. Code review — file by file
| File | Assessment |
|---|---|
| src/auth.mjs | Sound after fixes; refresh helper unwired; no revocation check |
| src/invitations.mjs | Logic sound; sequential redeem race (superseded by tx version); memoryStore test-only |
| src/firestore-store.mjs | NEW: tx redeem + current-auth gate; REST adapter missing |
| src/isolation.mjs | Allowlists sound; audit queue added; anchor/signing missing |
| src/builder-prompt.mjs | Complete prompt; untested against any model |
| builder-worker.js | Skeleton; store adapter throws in default export (deliberate fail-closed); no audit writes; no rate limit; /me leaks role only to self (ok) |
| companion-worker-auth-patch.js | Prepared only; log hygiene proven; client token send missing |
| firestore.rules.draft | Reviewed+patched; unexecuted; cost/spam concerns above |
| agents/AGENT-SPECS.md | Spec only; no agent code (Phase 4) |
| BUILDER_SYSTEM_PROMPT.md | Spec; keep synced with builder-prompt.mjs manually (drift risk) |
| docs/* | Accurate; deployment sequence still valid |
| IMPLEMENTATION-REPORT.md | Superseded in counts by this review (23→31 pass, emulator 1 placeholder→8 real skipped) |
| package.json | NEW: emulator devDeps declared, not installed |
TODOs/placeholders: chat 501 stub (intended Phase 2), production store
adapter, OWNER bootstrap execution, account-deletion extension to
platform/builder, Builder UI, audit anchoring, revocation check.
Missing deps: firebase-tools/Java (emulator), service credentials,
model provider decision.

## 8. Exactly what must complete BEFORE Phase 1 authorization
1. Brittany Phase 0 taps: Firebase project, Auth+Firestore enabled,
   rules publish decision, Gemini key, Cloudflare — then live-verify
   a real ID token (anon + email) against auth.mjs + JWKS endpoint.
2. Install emulator toolchain; EXECUTE 8 rules tests; fix failures;
   only then publish separation rules.
3. Wire verifyIdTokenWithRefresh into both workers; client sends ID
   token; AUTH_MODE log soak before enforce.
4. Build production Firestore store adapter (REST :commit transaction)
   + audit single-writer; re-run tx race against emulator/live.
5. OWNER bootstrap procedure rehearsed; account deletion extended.
6. Sage/Brittany approval of this review. Memory-logging approval
   remains separate and is not part of Phase 1.
Awaiting Brittany + Sage approval. No production changes made.
