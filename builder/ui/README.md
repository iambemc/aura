# Aura Builder — Hidden Developer Helper (Offline Demo)

**Direction correction (2026-12-27, Brittany + Sage):** Aura Builder is a
hidden, invitation-only AI developer helper integrated into the Aura
experience — NOT a separate traditional developer dashboard. The earlier
dashboard concept is superseded.

## How it works

- **Default screen:** the calm Aura Companion shell (mock demo). No
  developer tools are visible to normal users.
- **Discreet entry:** a small unobtrusive dot (bottom-right) or
  **Ctrl+Shift+B**. The entry point is **never security** — production
  authorization is server-side (invitation + entitlement checked on every
  Builder request).
- **Authorization gate:** mock invitation screen. Demo code: `AURA-DEMO`.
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
  publish) pause in-conversation for explicit approval; demo approvals
  only record the decision.
- All replies labeled **SIMULATED**; mock data only; no network, no
  credentials, no Companion grief content, separate histories.

## Open it

Open `index.html` in a browser, or from `builder/`: `npm run preview`
then http://localhost:4173. Press Ctrl+Shift+B or tap the discreet dot.

## Boundaries

Not deployed. Production Companion, its prompt/safety, and the separate
memory-logging work are untouched. Backend/security architecture unchanged.
