# Aura Builder — Hidden Developer Helper

**Direction correction (2026-12-27, Brittany + Sage):** Aura Builder is a
hidden, invitation-only AI developer helper integrated into the Aura
experience — NOT a separate traditional developer dashboard. The earlier
dashboard concept is superseded.

## How it works

- **Default screen:** the calm Aura Companion shell. No developer tools
  are visible to normal users. Companion chat is wired to the Companion
  proxy contract when configured; with the default empty config it is a
  clearly labeled SIMULATED offline fallback (crisis/988 logic still runs
  on-device first).
- **Discreet entry:** a small unobtrusive dot (bottom-right) or
  **Ctrl+Shift+B**. The entry point is **never security** — production
  authorization is server-side (invitation + entitlement checked on every
  Builder request).
- **Authorization check:** no code to type and no hardcoded credential.
  The discreet entry (or typing the activation phrase in Companion) runs
  `checkBuilderAuthorization()` — `GET /builder/me` on the configured
  Builder worker with the ID token if available. Offline, unconfigured,
  error, or non-Builder role fails closed: "Authorization unavailable"
  (discreet entry) or a generic Companion reply (activation phrase), with
  no Builder exposure. The phrase is never displayed or stored.
- **Conversational helper:** chat-first overlay. Suggested prompts: build
  an app, inspect project, explain code, fix an error, design
  architecture, security review, create tests, deploy.
- **Six agents behind the conversation:** Architect, Coding, Debug,
  Security, Testing, Learning — routing shown as an activity chip, not an
  agent-card dashboard.
- **Contextual workspace drawer (on demand):** current project, files,
  agent activity, approvals, history/audit. Nothing permanently occupies
  the screen.
- **Learn / Pro:** subtle toggle inside the helper.
- **Approvals inline:** sensitive operations (deploy/delete/secret/
  publish) pause in-conversation for explicit approval; approvals here
  only record the decision locally — the server still requires its own
  approval check.
- Builder chat posts to the Builder worker contract
  (`POST /builder/chat`) when configured and authorized; otherwise it
  fails closed as unavailable. Any offline/local reply is labeled
  **SIMULATED** or "local notice" — never presented as a live model.
- No Companion grief content in Builder; histories stay separate.

## Open it

Open `index.html` in a browser, or from `builder/`: `npm run preview`
then http://localhost:4173. With default config, Companion is in labeled
offline fallback and the authorization check fails closed — that is the
expected state. See the root README's UI configuration + developer
harness note to wire a local stub worker.

## Boundaries

Not deployed. Production Companion, its prompt/safety, and the separate
memory-logging work are untouched. Backend/security architecture unchanged.
