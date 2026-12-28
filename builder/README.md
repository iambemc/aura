# Aura Builder (feature/aura-builder)

Invitation-only AI development workspace. Separate intelligence from
Aura Companion: separate worker, system prompt, context, histories.
Companion grief memory never enters Builder; Builder data never enters
Companion. **Not deployed. Phase 1 not authorized. Main untouched.**

## Run tests (offline, Node 20+, zero deps)
```bash
cd builder
npm test   # builder-prep + review + continue + activation + functional-backend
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
  builder-chat, agents (six agents + orchestrator), model-provider
  (Gemini + labeled fake test double), security, audit-store,
  owner-bootstrap, account-deletion
- `ui/index.html` — Companion shell + hidden Builder helper (offline fallback by default)
- `companion-redesign/index.html` — warm sanctuary redesign shell (same wiring)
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
With default (empty) configuration nothing is sent anywhere: Companion
replies are labeled SIMULATED offline fallback and Builder authorization
fails closed (see UI configuration below).

## UI direction correction (2026-12-27)
Aura Builder is a **hidden, invitation-only conversational developer
helper** inside the Aura experience — not a traditional dashboard. The
dashboard UI is superseded. `ui/index.html` now opens on the Companion
shell; Builder is reached via a discreet dot or Ctrl+Shift+B (entry is
never security), which triggers a server-side authorization check
(`GET /builder/me`); only an entitled account sees the chat-first helper
with the six agents behind the conversation and a contextual workspace
drawer. Unconfigured/offline/unauthorized fails closed in Companion.

## SCANISTA activation phrase
Typing or speaking **Scanista** in Companion is intercepted before the
Companion send path (never sent to the Companion AI, never saved to
history/journal/memory) and triggers a server-side auth + entitlement
check (`GET /builder/me`, re-read per request, fail closed). The phrase
is a doorway, **not a credential** — alone it opens nothing; unauthorized
users stay in Companion with a generic response. Owner-configurable
(`src/activation.mjs`, default "Scanista"). In the UI shells this is
`checkBuilderAuthorization()`: configured Builder worker `GET /builder/me`
with the ID token if available; offline/no config/error/non-Builder role
fails closed with a generic Companion message. Return via
"Return to Aura"; both conversations preserved separately.
## UI configuration (both HTML shells)

Both `ui/index.html` and `companion-redesign/index.html` read an optional
host-injected `window.AURA_CONFIG` (set before the page script runs):

```js
window.AURA_CONFIG = {
  companionProxyUrl: "", // base URL; POST {base}/chat {message, history}
  builderWorkerUrl: "",  // base URL; GET {base}/builder/me, POST {base}/builder/chat
  getIdToken: null       // async () => Firebase ID token | null
};
```

Defaults are empty placeholders. With no configuration: Companion replies
are a clearly labeled **SIMULATED offline fallback** (nothing is sent;
crisis/988 handling still runs on-device first), and Builder
**fails closed** — typing/speaking the activation phrase or using the
discreet entry runs `checkBuilderAuthorization()` against the configured
Builder worker's `GET /builder/me` (Bearer ID token if available); offline,
unconfigured, error, or non-Builder role leaves the user in Companion with
a generic message / "Authorization unavailable" state and no Builder
exposure. There is **no demo credential** and no hardcoded code of any kind
in the UI. The activation phrase is never displayed, stored, or sent to
the Companion AI; Companion and Builder histories stay separate.

## Developer harness note (local development only — not user-facing)

There is no demo credential to type. To exercise the authorized Builder
path locally, run your own stub Builder worker implementing
`GET /builder/me` -> `{"role":"OWNER"}` and `POST /builder/chat` ->
`{"text":"...","agent":"orchestrator"}`, then inject
`window.AURA_CONFIG = { builderWorkerUrl: "http://localhost:<port>",
companionProxyUrl: "", getIdToken: async () => "local-dev-token" }`
from a local host page or a throwaway local copy of the HTML. Never ship
the stub, a dev token, or a filled-in config in a user-facing build, and
never commit real URLs/tokens as defaults — the shipped placeholders stay
empty and fail closed.

