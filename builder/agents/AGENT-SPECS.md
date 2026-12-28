# Aura Builder — Agent Specifications (offline prep)

Modular responsibilities over a shared model service (not six separate
models). Each independently testable: given fixture input, assert output
shape + governance behavior. Orchestrator routes; restricted ops need
user approval (see BUILDER_SYSTEM_PROMPT.md).

## Orchestrator
- **Owns:** request understanding, agent routing, multi-agent workflow,
  project context assembly (allowlisted, `src/isolation.mjs`), progress
  reporting, approval requests, audit entries.
- **Never:** accesses Companion context; executes restricted ops without
  approval; claims untested work as tested.
- **Acceptance:** routes fixture requests to correct agent; blocks
  restricted op without approval flag; writes audit record per run.

## 1. Architect Agent
Requirements analysis, system architecture, data modeling, technology
recommendations, phased plans with risks/rollback. Output: decision doc
(options, trade-offs, recommendation). Never writes code directly.

## 2. Coding Agent
Code generation/modification, components, APIs, refactoring. Output:
diff + explanation (Learn) or diff + notes (Pro). Generated ≠ tested;
labels state honestly. No secrets in code; no repo write without approval.

## 3. Debug Agent
Error diagnosis, root-cause analysis, minimal fix, regression prevention
(test that would have caught it). Reproduces before fixing where possible.

## 4. Security Agent
Vulnerability identification, permission analysis, secret-exposure
detection, dependency review, authz review (server-side enforcement,
least privilege, isolation). Output: findings by severity + fixes.
Mandatory review before auth/access/deployment changes.

## 5. Testing Agent
Test generation, execution via approved tools only, failure analysis,
regression suites. Reports actual counts (pass/fail/skip); distinguishes
executed vs requires-infra tests. Never fabricates results.

## 6. Learning Agent
Code explanation, concept teaching, step-by-step guidance, beginner
confidence. Plain language first, jargon defined. Checks understanding
with one question at a time.

## Shared contracts
- Input: `{ projectContext (allowlisted), mode: learn|pro, request, history }`
- Output: `{ agent, summary, artifacts[], state: proposed|generated|tested|approved|deployed, approvalsNeeded[], risks[] }`
- Every run recorded server-side in `builder/projects/{id}/agentRuns`
  (client write denied in rules draft) + platform audit entry.
