# Aura Builder — Offline Interface Demo

Standalone, offline preview of the Aura Builder developer workspace.
**Invitation only. Mock data only. Not deployed, not production.**

## Open it

Open `index.html` directly in any modern browser (double-click the file).
No server, build step, account, or network connection is needed — the page
is a single self-contained HTML/CSS/JS file with no external resources.

## What it demonstrates

- **Dashboard** — current project, project count, guidance mode, active
  agent, pending approvals.
- **Projects** — create, select, archive/unarchive, and (via the approval
  gate) delete projects. Three demo projects are seeded on first load.
  State persists only in the browser's `localStorage`
  (key `auraBuilderOfflineDemo.v1`); "Reset demo data" restores the seeds.
- **Learn / Pro toggle** — changes guidance tone throughout: Learn is
  plain-language and step-by-step; Pro is terse and diff-first.
- **Developer conversation** — mock agent replies simulated locally.
  No network calls are made.
- **Six agents + Orchestrator** — Architect, Coding, Debug, Security,
  Testing, and Learning agents, with the Orchestrator's routing decision
  (agent + reason + mode + project) displayed after every message. An agent
  can also be selected directly to take the next request.
- **Project context & files** — files grouped by folder; only checked files
  count toward the mock context estimate. Mock file paths can be added.
- **Approval controls** — repository write, delete, deploy, and secret
  change are gated: each opens an explicit approve/reject dialog (approval
  requires ticking a confirmation), can be deferred as pending, and every
  request, decision, and routing event is written to the on-screen audit
  list. Mentioning a sensitive operation in chat also triggers the gate.
  Approving in this demo only records the decision — nothing is written,
  deleted, deployed, or changed anywhere.
- **Responsive + accessible** — collapses to one column on small screens;
  labeled controls, `aria-pressed` mode/agent state, live regions for chat
  and audit, modal dialog semantics, keyboard support (Enter to send,
  Escape defers an approval).

## Boundaries

- Independent Builder workspace; contains no content from any other Aura
  experience.
- No credentials, keys, or secrets anywhere in the file; the "secret
  change" control is a labeled mock gate only.
- Nothing here deploys, publishes, or contacts a server. Moving any of this
  toward a live system requires separate review and explicit approval.
