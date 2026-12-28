# Aura Platform — Data Model + API Contracts (offline prep)

## Data model (Firestore; Companion paths unchanged)
```
artifacts/{appId}/users/{uid}/journalEntries|memoryProfile|memoryLog|blockedAuthors  (Companion, owner-only)
artifacts/{appId}/public/data/remembranceWall|reports                                (Companion)
platform/users/{uid}          { displayName, createdAt, preferences }        // no role field
platform/entitlements/{uid}   { uid, role: OWNER|BUILDER_MEMBER, grantedAt,
                                grantedVia, invitationHash, revokedAt }      // server-write only
platform/invitations/{hash}   { tokenHash, role, createdBy, createdAt,
                                expiresAt, status, redeemedBy, redeemedAt, revokedAt } // server-only
platform/audit/{id}           { actor, action, target, result, approvalRef,
                                timestamp, prevHash, hash }                  // server-only append
builder/profiles/{uid}        { mode: learn|pro, techPreferences, updatedAt }
builder/projects/{id}         { ownerUid, name, mode, techStack, requirements,
                                shareUids[], createdAt, updatedAt }
builder/projects/{id}/conversations/{id}  { messages[], createdAt, updatedAt }
builder/projects/{id}/agentRuns/{id}      { agent, state, summary, approvals, timestamp } // server-write
```
Isolation: no document references both experiences' private content;
Builder context allowlist in `src/isolation.mjs`; rules in
`firestore.rules.draft`. Retention/deletion: account deletion must extend
to platform + builder subtrees before Builder launch (gap, Phase 1).

## API contracts (Builder worker; all require Bearer Firebase ID token)
| Route | Auth | Body | Success | Errors |
|---|---|---|---|---|
| GET /builder/ping | Builder entitlement | — | 200 {ok, experience, role} | 401 no/invalid token, 403 not entitled/anonymous |
| GET /builder/me | signed-in | — | 200 {uid, role} (COMPANION_MEMBER default) | 401 |
| POST /builder/invitations | OWNER | {} | 201 {invitationToken (once), expiresAt, role} | 401/403 |
| POST /builder/invitations/redeem | signed-in non-anon | {token} | 200 {ok, role} | 403 invalid/expired/reused/revoked/anonymous |
| POST /builder/chat | Builder entitlement | {message, context(allowlisted)} | Phase 2; Phase 1 stub 501 | 400 cross-context field, 401/403 |
| POST /chat, /tts (Companion worker) | AUTH_MODE gate (patch prepared) | unchanged | unchanged | 401 when enforce |

Redeem must be a Firestore transaction in production (invite status +
entitlement write atomic) — logic version is sequential; race noted in
`src/invitations.mjs`. Invitation tokens: 32 random bytes, SHA-256 hash
at rest, 7-day default expiry, single-use, revocable, never logged.
Roles: OWNER (invites, revoke, config, audit), BUILDER_MEMBER (projects,
agents, integrations), COMPANION_MEMBER (Companion only, default).
Guests (anonymous) can never hold Builder entitlement.

## Continue-development additions (offline, 2026-12-27)
New endpoints: GET/POST /builder/projects, GET/PATCH/DELETE /builder/projects/{id}
(DELETE requires approval {op:'file.delete',approved:true,approvedBy}),
GET/POST /builder/projects/{id}/conversations,
POST /builder/projects/{id}/conversations/{id}/messages (Builder chat, agent routing),
POST /builder/chat (provider-injectable; 501 fail-closed without provider),
POST /builder/approvals/check, POST /builder/entitlements/revoke (OWNER).
All: Bearer Firebase ID token (key-refresh verify), per-request server
entitlement check, rate limit 120/min/user, secret-redacted errors/content.
Production adapter: src/firestore-rest.mjs (injectable fetch/token provider;
service-account OAuth2 token provider is Phase 1 wiring, secret in Worker env).
Account deletion: src/account-deletion.mjs plan+execute (Companion+Builder+platform).
OWNER bootstrap: src/owner-bootstrap.mjs + scripts/rehearse-owner-bootstrap.mjs.

## Functional backend additions (branch code, not deployed)
- Model provider `src/model-provider.mjs`: Gemini generateContent over
  injectable fetch; key only from caller-supplied secret/env
  (`BUILDER_MODEL_API_KEY`/`GEMINI_API_KEY`), sent as `x-goog-api-key`
  header, never in URL/logs/errors (redacted). Structured JSON via
  `responseSchema`. `createFakeProvider` is a labeled test double only.
- Agents `src/agents.mjs`: Architect/Coding/Debug/Security/Testing/
  Learning, each own system prompt, declarative tools, Learn/Pro
  permissions (Learn: no sensitive ops; Learning: none in either mode).
  Orchestrator classifies intent, gates sensitive ops behind approval
  (provider not called while gated; chat layer never executes), validates
  structured output `{agent,summary,artifacts,state,approvalsNeeded,risks}`
  (unproven tested/deployed/approved downgraded), emits audit events.
- Owner endpoints (OWNER only, per-request server check, fail closed):
  POST/GET /builder/invitations, POST /builder/invitations/expire|revoke
  ({tokenHash}), GET /builder/entitlements,
  POST /builder/entitlements/grant ({uid,role,allowedModes?}) |revoke
  (self-revoke denied), GET /builder/audit?limit=, GET /builder/audit/verify
  (503 when audit/list backing not configured).
- Project inspection (ownership/share-checked, secrets redacted):
  GET /builder/projects/{id}/context, GET .../files, GET .../files/{path}.
- Learn/Pro server enforcement: entitlement `allowedModes` + project mode
  bound the client-requested mode; Learn project/entitlement cannot
  escalate to Pro (403). Chat state is now the structured state
  (proposed|generated|approved), replacing `generated-not-tested`.
