# Aura Builder — Continue Development Report (offline + feature branch)
Date: 2026-12-27. Phase 1 NOT authorized. No deploy, no published rules,
no production change, Companion preserved, memory logging separate/untouched.

## New features implemented (offline, builder-prep/)
- Firestore REST production adapter (`src/firestore-rest.mjs`): injectable
  fetch/token provider, value encode/decode, get/set/delete/list,
  beginTransaction/commit/rollback, store interface. Mock-tested, NOT live.
- Builder endpoints: projects CRUD, conversations, project chat messages,
  /builder/chat (provider-injectable, stub offline, 501 fail-closed without
  provider), approvals check, entitlement revoke. Per-request server
  entitlement check, key-refresh token verify, rate limit, redacted errors.
- Builder chat (`src/builder-chat.mjs`): agent routing (Orchestrator +
  Architect/Coding/Debug/Security/Testing/Learning), Learn/Pro, context
  allowlist, prompt-injection guard, secret redaction, generated-not-tested state.
- Projects/conversations (`src/projects.mjs`): cross-user isolation, shares,
  owner-only delete with approval gate, sensitive-op approval controls.
- Security (`src/security.mjs`): secret redaction patterns, rate limiter,
  error envelope.
- Audit service (`src/audit-store.mjs`): serialized appends, head pointer,
  20-concurrent-append test passes, chain verifies.
- OWNER bootstrap (`src/owner-bootstrap.mjs` + rehearsal script): one-time,
  secret + non-anonymous, second bootstrap denied (rehearsed locally).
- Account deletion (`src/account-deletion.mjs`): plan + execute covering
  Companion, Builder, platform; audit retained (no private content).
- Companion auth patch: key-refresh wiring (prepared only, not applied).
- Builder UI (`ui/index.html`): standalone offline demo — dashboard,
  projects, Learn/Pro, conversation, agents, files/context, approvals.

## Tests executed
`npm test` = node --test builder-prep + review + continue suites:
**46 pass, 0 fail, 0 skipped** (mocked/local evidence only).
New continue suite (15): REST adapter mock, project isolation, conversation
redaction, approvals, chat routing/injection/separation, redaction, rate
limit, audit concurrency, bootstrap, deletion, worker E2E, stale/revoked.
Bootstrap rehearsal script executed successfully.

## Tests NOT RUN (infrastructure-blocked, never counted as passed)
- Firestore emulator rules tests (8 cases): `npm run test:emulator`
  (needs firebase-tools + Java + npm install)
- Live Firebase ID-token verification (anon + email/password)
- Live Firestore transaction contention, deployed worker tests
- AUTH_MODE log-to-enforce soak on real traffic

## Technical debt / remaining
- Service-account OAuth2 token provider wiring (Phase 1, Worker secret)
- Model provider selection + live chat; execution sandbox (Phase 5)
- Audit external anchoring; rate limiter Durable Object/KV backing
- Client token-sending flow in real UI; OWNER bootstrap live rehearsal
- Emulator toolchain install + rules execution before any publish

## Production confirmation
Main untouched by this work; branch feature/aura-builder only.
No deploy, no published rules, no credentials, no memory-logging changes.

## UI direction correction (2026-12-27)
Per Brittany + Sage: Builder redesigned from dashboard to hidden
conversational developer helper integrated into Aura. Companion shell is
the default; discreet entry (dot / Ctrl+Shift+B, never security); mock
invitation gate; chat-first helper; six agents behind the conversation;
contextual drawer for project/files/activity/approvals/audit; Learn/Pro
toggle inside helper; inline approvals. Backend/security untouched.
Not deployed; production and memory logging untouched.

## SCANISTA activation phrase (Dec 27, 2026)
Implemented `src/activation.mjs` + `tests/activation.test.mjs` (10 tests);
integrated into companion-redesign preview (text + voice transcript) and
builder ui (text). Phrase intercepted pre-send, never saved, server-side
entitlement check required, fail closed, generic unauthorized response,
discreet return preserving both histories. Suite: 56 pass, 0 fail.
Emulator/live still NOT RUN. Branch only; not deployed.
