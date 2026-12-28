// Aura Builder worker — separate worker, NOT deployed, NOT merged into
// Companion. Invitation-only; every route server-side gated, fail closed.
// Branch code: projects, conversations, agent chat (provider injectable,
// src/agents.mjs + src/model-provider.mjs), approvals, owner administration
// (invitations/entitlements/audit review), project context/file inspection,
// Learn/Pro enforcement, rate limit, secret redaction, key-refresh auth.
import { verifyIdTokenWithRefresh, bearerToken } from './src/auth.mjs';
import { requireBuilder, requireOwner, createInvitation, redeemInvitation,
  revokeInvitation, expireInvitation, grantEntitlement, revokeEntitlement } from './src/invitations.mjs';
import { sanitizeBuilderContext } from './src/isolation.mjs';
import { BUILDER_SYSTEM_PROMPT } from './src/builder-prompt.mjs';
import { builderChat } from './src/builder-chat.mjs';
import { createProject, listProjects, getProject, updateProject, deleteProject,
  createConversation, appendMessage, listConversations, requireApproval, SENSITIVE_OPS,
  getProjectContext, listProjectFiles, inspectProjectFile } from './src/projects.mjs';
import { makeRateLimiter, errorEnvelope, HttpError } from './src/security.mjs';

const ALLOWED_ORIGIN = 'https://iambemc.github.io';
const cors = { 'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization', Vary: 'Origin' };
const json = (b, s = 200) => new Response(JSON.stringify(b),
  { status: s, headers: { 'Content-Type': 'application/json', ...cors } });

// Learn/Pro enforcement, server-side. The client's requested mode is a
// hint only: entitlement allowedModes (owner-granted) and the project's
// own mode bound it. Escalating a Learn project/entitlement to Pro is
// denied; downgrading Pro -> Learn is always allowed.
export function resolveMode(ent, project, requested) {
  if (requested !== undefined && requested !== null && requested !== ''
      && !['learn', 'pro'].includes(requested))
    throw new HttpError('chat/bad-mode', 'mode must be learn|pro');
  const allowed = Array.isArray(ent?.allowedModes) && ent.allowedModes.length
    ? ent.allowedModes : ['learn', 'pro'];
  let mode = requested || project?.mode || (allowed.includes('learn') ? 'learn' : 'pro');
  if (!allowed.includes(mode))
    throw new HttpError('mode/not-allowed',
      `Mode '${mode}' is not permitted for this account`, 403);
  if (project?.mode === 'learn' && mode === 'pro')
    throw new HttpError('mode/not-allowed',
      'This project is in Learn mode; Pro operations are not permitted', 403);
  return mode;
}

// deps: { store (invitations), docStore (projects), projectId,
//         jwksProvider(force)->jwks, provider (model, optional), audit }
export function makeHandler(deps = {}) {
  const { store, docStore, projectId, jwksProvider, provider, audit } = deps;
  const limiter = deps.rateLimiter || makeRateLimiter({ limit: 120, windowMs: 60000 });
  return async function fetchHandler(request) {
    const origin = request.headers.get('Origin');
    if (origin && origin !== ALLOWED_ORIGIN) return json({ error: 'Origin not allowed' }, 403);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    const { pathname } = url;
    const seg = pathname.split('/').filter(Boolean); // ['builder',...]
    try {
      const auth = await verifyIdTokenWithRefresh(bearerToken(request), { projectId, jwksProvider });
      if (!store) throw new HttpError('builder/not-configured', 'Builder not configured', 503);
      const rl = limiter.check(auth.uid);
      if (!rl.ok) { const e = new HttpError('rate/limited', 'Too many requests', 429);
        e.retryAfterMs = rl.retryAfterMs; throw e; }
      const body = ['POST', 'PATCH', 'DELETE'].includes(request.method)
        ? await request.json().catch(() => ({})) : {};
      const log = async (action, target, result = 'ok') => {
        try { await audit?.append({ actor: auth.uid, action, target, result }); } catch {} };

      if (pathname === '/builder/ping' && request.method === 'GET') {
        const ent = await requireBuilder(store, auth);
        return json({ ok: true, experience: 'builder', role: ent.role });
      }
      if (pathname === '/builder/me' && request.method === 'GET') {
        const ent = await store.getEntitlement(auth.uid);
        return json({ uid: auth.uid, role: ent && !ent.revokedAt ? ent.role : 'COMPANION_MEMBER' });
      }
      if (pathname === '/builder/invitations/redeem' && request.method === 'POST') {
        const ent = await redeemInvitation(store, body.token,
          { uid: auth.uid, isAnonymous: auth.isAnonymous });
        await log('invitation.redeem', ent.role);
        return json({ ok: true, role: ent.role });
      }

      // --- Owner administration: owner-only, checked server-side per
      // request against the entitlement store; fail closed when a backing
      // capability (list/audit) is not configured. ---
      const isOwnerRoute =
        pathname === '/builder/invitations'
        || pathname === '/builder/invitations/revoke'
        || pathname === '/builder/invitations/expire'
        || pathname === '/builder/entitlements'
        || pathname === '/builder/entitlements/grant'
        || pathname === '/builder/entitlements/revoke'
        || pathname === '/builder/audit'
        || pathname === '/builder/audit/verify';
      if (isOwnerRoute) {
        await requireOwner(store, auth); // 401/403 for everyone else
        if (pathname === '/builder/invitations' && request.method === 'POST') {
          const { token, record } = await createInvitation(store,
            { createdBy: auth.uid, role: body.role, ttlMs: body.ttlMs });
          await log('invitation.create', record.role);
          return json({ invitationToken: token, tokenHash: record.tokenHash,
            expiresAt: record.expiresAt, role: record.role }, 201);
        }
        if (pathname === '/builder/invitations' && request.method === 'GET') {
          if (typeof store.listInvites !== 'function')
            throw new HttpError('builder/not-configured', 'Invitation listing not configured', 503);
          const invites = (await store.listInvites()).map(({ tokenHash, role, createdBy,
            createdAt, expiresAt, status, redeemedBy, revokedAt }) =>
            ({ tokenHash, role, createdBy, createdAt, expiresAt, status, redeemedBy, revokedAt }));
          return json({ invitations: invites });
        }
        if (pathname === '/builder/invitations/revoke' && request.method === 'POST') {
          const rec = await revokeInvitation(store, String(body.tokenHash || ''));
          await log('invitation.revoke', rec.role);
          return json({ ok: true, status: rec.status });
        }
        if (pathname === '/builder/invitations/expire' && request.method === 'POST') {
          const rec = await expireInvitation(store, String(body.tokenHash || ''));
          await log('invitation.expire', rec.role);
          return json({ ok: true, status: rec.status, expiresAt: rec.expiresAt });
        }
        if (pathname === '/builder/entitlements' && request.method === 'GET') {
          if (typeof store.listEntitlements !== 'function')
            throw new HttpError('builder/not-configured', 'Entitlement listing not configured', 503);
          return json({ entitlements: await store.listEntitlements() });
        }
        if (pathname === '/builder/entitlements/grant' && request.method === 'POST') {
          const ent = await grantEntitlement(store, body.uid,
            { role: body.role, allowedModes: body.allowedModes, grantedBy: auth.uid });
          await log('entitlement.grant', `${ent.uid}:${ent.role}`);
          return json({ ok: true, uid: ent.uid, role: ent.role, allowedModes: ent.allowedModes });
        }
        if (pathname === '/builder/entitlements/revoke' && request.method === 'POST') {
          if (body.uid === auth.uid)
            throw new HttpError('owner/self-revoke',
              'Owner cannot revoke their own entitlement (lockout protection)', 403);
          await revokeEntitlement(store, body.uid);
          await log('entitlement.revoke', String(body.uid));
          return json({ ok: true });
        }
        if (pathname === '/builder/audit' && request.method === 'GET') {
          if (!audit || typeof audit.entries !== 'function')
            throw new HttpError('builder/not-configured', 'Audit review not configured', 503);
          const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit'), 10) || 100, 1), 500);
          const entries = await audit.entries();
          return json({ entries: entries.slice(-limit), total: entries.length });
        }
        if (pathname === '/builder/audit/verify' && request.method === 'GET') {
          if (!audit || typeof audit.verify !== 'function')
            throw new HttpError('builder/not-configured', 'Audit review not configured', 503);
          return json(await audit.verify());
        }
        return json({ error: 'Not found' }, 404);
      }

      // Everything below requires Builder entitlement, checked per request
      // against server store (stale token claims never trusted).
      const ent = await requireBuilder(store, auth);
      if (!docStore && pathname.startsWith('/builder/projects'))
        throw new HttpError('builder/not-configured', 'Project store not configured', 503);

      if (pathname === '/builder/projects' && request.method === 'POST') {
        resolveMode(ent, null, body.mode); // Pro project needs Pro permission
        const p = await createProject(docStore, auth, body);
        await log('project.create', p.id); return json(p, 201);
      }
      if (pathname === '/builder/projects' && request.method === 'GET')
        return json({ projects: await listProjects(docStore, auth) });
      if (seg[1] === 'projects' && seg[2] && seg.length === 3) {
        if (request.method === 'GET') return json(await getProject(docStore, auth, seg[2]));
        if (request.method === 'PATCH') {
          const existing = await getProject(docStore, auth, seg[2]);
          if (body.mode && body.mode !== existing.mode) resolveMode(ent, null, body.mode);
          return json(await updateProject(docStore, auth, seg[2], body));
        }
        if (request.method === 'DELETE') {
          const r = await deleteProject(docStore, auth, seg[2], { approval: body.approval });
          await log('project.delete', seg[2]); return json(r);
        }
      }
      // Project context / file inspection (ownership-checked in projects.mjs)
      if (seg[1] === 'projects' && seg[2] && seg[3] === 'context'
          && seg.length === 4 && request.method === 'GET')
        return json(await getProjectContext(docStore, auth, seg[2]));
      if (seg[1] === 'projects' && seg[2] && seg[3] === 'files' && request.method === 'GET') {
        if (seg.length === 4)
          return json({ files: await listProjectFiles(docStore, auth, seg[2]) });
        const path = seg.slice(4).map(decodeURIComponent).join('/');
        return json(await inspectProjectFile(docStore, auth, seg[2], path));
      }
      if (seg[1] === 'projects' && seg[3] === 'conversations' && seg.length === 4) {
        if (request.method === 'POST')
          return json(await createConversation(docStore, auth, seg[2], body), 201);
        if (request.method === 'GET')
          return json({ conversations: await listConversations(docStore, auth, seg[2]) });
      }
      if (seg[1] === 'projects' && seg[3] === 'conversations' && seg[5] === 'messages'
          && request.method === 'POST') {
        const project = await getProject(docStore, auth, seg[2]);
        const mode = resolveMode(ent, project, body.mode);
        const context = { ...(body.context || {}), projectId: project.id,
          projectName: project.name, mode, techStack: project.techStack,
          requirements: project.requirements };
        const chat = await builderChat({ message: body.message, context,
          history: body.history, mode, agent: body.agent, operation: body.operation,
          tool: body.tool, approval: body.approval, provider, audit, actor: auth.uid });
        await appendMessage(docStore, auth, seg[2], seg[4],
          { role: 'user', content: body.message });
        const conv = await appendMessage(docStore, auth, seg[2], seg[4],
          { role: 'assistant', content: chat.text, agent: chat.agent });
        return json({ ...chat, conversationId: conv.id });
      }
      if (pathname === '/builder/chat' && request.method === 'POST') {
        const context = sanitizeBuilderContext(body.context || {}); // isolation first
        if (!provider) throw new HttpError('chat/not-configured',
          'Builder model provider not configured (offline prep)', 501);
        let project = null;
        if (context.projectId) {
          if (!docStore)
            throw new HttpError('builder/not-configured', 'Project store not configured', 503);
          project = await getProject(docStore, auth, context.projectId); // ownership
        }
        const mode = resolveMode(ent, project, body.mode);
        return json(await builderChat({ message: body.message, context,
          history: body.history, mode, agent: body.agent, operation: body.operation,
          tool: body.tool, approval: body.approval, provider, audit, actor: auth.uid }));
      }
      if (pathname === '/builder/approvals/check' && request.method === 'POST') {
        if (!SENSITIVE_OPS.includes(body.op))
          throw new HttpError('approval/unknown-op', 'Unknown sensitive operation');
        if (body.mode === 'learn')
          throw new HttpError('mode/pro-required',
            'Sensitive operations are not permitted in Learn mode', 403);
        requireApproval(body.approval, body.op);
        await log('approval.granted', body.op);
        return json({ ok: true, op: body.op, state: 'approved-not-executed' });
      }
      return json({ error: 'Not found' }, 404);
    } catch (e) {
      const { status, body } = errorEnvelope(e);
      return json(body, status);
    }
  };
}
export { BUILDER_SYSTEM_PROMPT };
export default {
  async fetch(request, env) {
    if (!env?.FIREBASE_PROJECT_ID || !env?.BUILDER_STORE_CONFIGURED)
      return json({ error: 'Builder not configured' }, 503);
    return json({ error: 'Production wiring pending Phase 1 authorization' }, 503);
  },
};
