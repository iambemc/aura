# Aura Builder (feature/aura-builder)

Invitation-only AI development workspace. Separate intelligence from
Aura Companion: separate worker, system prompt, context, histories.
Companion grief memory never enters Builder; Builder data never enters
Companion. **Not deployed. Phase 1 not authorized. Main untouched.**

## Run tests (offline, Node 20+, zero deps)
```bash
cd builder
node --test tests/builder-prep.test.mjs tests/review.test.mjs tests/continue.test.mjs
node scripts/rehearse-owner-bootstrap.mjs
```
Firestore emulator rules tests (require firebase-tools + Java, NOT run offline):
```bash
npm install
npm run test:emulator
```

## Layout
- `builder-worker.js` — Builder worker (all routes server-side gated)
- `companion-worker-auth-patch.js` — prepared auth gate, NOT applied to live Companion
- `src/` — auth, invitations, isolation, firestore-rest adapter, projects,
  builder-chat, security, audit-store, owner-bootstrap, account-deletion
- `ui/index.html` — standalone offline Builder interface demo (mock data)
- `agents/`, `docs/`, `BUILDER_SYSTEM_PROMPT.md`, `firestore.rules.draft` (NOT published)
- `IMPLEMENTATION-REPORT.md`, `REVISED-TECHNICAL-REVIEW.md`, `CONTINUE-DEVELOPMENT-REPORT.md`

## Environment variables (production, later — secrets never in repo/chat)
| Var | Where | Purpose |
|---|---|---|
| FIREBASE_PROJECT_ID | both workers | token iss/aud verification |
| AUTH_MODE | Companion worker | off \| log \| enforce rollout |
| BUILDER_STORE_CONFIGURED | Builder worker | fail-closed gate |
| FIRESTORE service credentials | Builder worker secret | REST adapter token provider |
| BUILDER_MODEL_API_KEY | Builder worker secret | model provider (Phase 2) |
| BOOTSTRAP_SECRET | one-time, secret manager | OWNER bootstrap |

## Boundaries
No deploy, no published rules, no production changes, no live Builder
access until Brittany + Sage authorize Phase 1.

## Local preview (see and click Aura Builder)
Requirements: Node 20+ only. No install, no credentials, no production connection.
```bash
git checkout feature/aura-builder
cd builder
npm run preview
```
Then open **http://localhost:4173** in your browser. Stop with Ctrl+C.
Port busy? `node serve.mjs 4174` then open http://localhost:4174.
All data is local mock data; agent replies are labeled SIMULATED.

## UI direction correction (2026-12-27)
Aura Builder is a **hidden, invitation-only conversational developer
helper** inside the Aura experience — not a traditional dashboard. The
dashboard UI is superseded. `ui/index.html` now opens on the Companion
shell; Builder is reached via a discreet dot or Ctrl+Shift+B, then a mock
invitation gate (demo code `AURA-DEMO`; entry is never security —
authorization stays server-side), then a chat-first helper with the six
agents behind the conversation and a contextual workspace drawer.

## SCANISTA activation phrase
Typing or speaking **Scanista** in Companion is intercepted before the
Companion send path (never sent to the Companion AI, never saved to
history/journal/memory) and triggers a server-side auth + entitlement
check (`GET /builder/me`, re-read per request, fail closed). The phrase
is a doorway, **not a credential** — alone it opens nothing; unauthorized
users stay in Companion with a generic response. Owner-configurable
(`src/activation.mjs`, default "Scanista"). Preview mock: authorized only
after the demo invitation gate passes in-session. Return via
"Return to Aura"; both conversations preserved separately.
