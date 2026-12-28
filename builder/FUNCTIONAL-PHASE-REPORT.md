# Aura Functional Phase Report — Dec 27, 2026
Branch feature/aura-builder only. No deploy, merge, rules publish, production change, or production credentials.

## Implemented (code, tested offline)
- Scanista activation: typed/spoken, case-insensitive, intercepted pre-Companion, never stored/displayed; UI calls Builder worker GET /builder/me with ID token; fail-closed generic state; AURA-DEMO removed everywhere (grep 0).
- Builder AI: Gemini provider (key env/secret only, header, structured output, redaction, fail-closed missing key), six agents with own prompts/tools/Learn-Pro permissions, orchestrator routing, structured validation, approval gates (provider not called while gated), audit events.
- Owner beta: invitation create/list/expire/revoke, entitlement grant/revoke (self-revoke denied), audit review/verify endpoints, owner-only per-request checks.
- Project context/file inspection ownership-checked, secret-redacted; Learn/Pro enforced server-side.
- Companion features: journal, memory profile/log, important dates/upcoming, wall, report/block, settings, export, account deletion; owner-only; companion chat client proxy contract, crisis pre-check 988/741741/911, context allowlist titles only, Builder fields rejected.
- Mobile/app-store prep doc; Builder excluded from store build recommendation.
- UI chat wiring config-gated; empty config = labeled SIMULATED offline fallback (Companion) / fail-closed unavailable (Builder).

## Still simulated/incomplete (honest)
- No live Firebase/Cloudflare/Gemini: provider mock-fetch tested, fake provider is labeled test double; emulator rules tests NOT RUN; live token verification pending Phase 0.
- Tools declarative, no execution sandbox/repo/deploy; approval flag not signed record.
- Production store list/audit backing, report-hiding server endpoint, Firebase Auth deletion, host AURA_CONFIG injection pending.
- Live Companion integration of redesign skin pending separate approval.

## Tests
npm test: 84 pass, 0 fail (activation, isolation, owner, agents, companion features, crisis, deletion). Emulator/live NOT RUN.
Security: unauthorized/anonymous/stale-claim/revoked denied; isolation both directions; secret scan clean.
Mobile: responsive UI preserved, bottom tabs; doc complete; no submission.

## Blockers/next
Brittany Phase 0 Firebase/Cloudflare taps + Phase 1 authorization; emulator execution; live token + Gemini verification; production store adapter; signed approvals; sandbox decision.
