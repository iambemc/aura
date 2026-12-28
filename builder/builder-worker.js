// Aura Builder worker — separate worker, NOT deployed, NOT merged into
// Companion. Invitation-only; every route server-side gated, fail closed.
// Offline-complete: projects, conversations, chat (provider injectable),
// approvals, audit, rate limit, secret redaction, key-refresh auth.
import { verifyIdTokenWithRefresh, bearerToken } from './src/auth.mjs';
import { requireBuilder, requireOwner, createInvitation, redeemInvitation, revokeEntitlement } from './src/invitations.mjs';
import { sanitizeBuilderContext } from './src/isolation.mjs';
import { BUILDER_SYSTEM_PROMPT } from './src/builder-prompt.mjs';
import { builderChat } from './src/builder-chat.mjs';
import { createProject, listProjects, getProject, updateProject, deleteProject,
  createConversation, appendMessage, listConversations, requireApproval, SENSITIVE_OPS } from './src/projects.mjs';
import { makeRateLimiter, errorEnvelope, HttpError } from './src/security.mjs';

const ALLOWED_ORIGIN = 'https://iambemc.github.io';
const cors = { 'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization', Vary: 'Origin' };
const json = (b, s = 200) => new Response(JSON.stringify(b),
  { status: s, headers: { 'Content-Type': 'application/json', ...cors } });

// deps: { store (invitations), docStore (projects), projectId,
//         jwksProvider(force)->jwks, provider (model, optional), audit }
export function makeHandler(deps = {}) {
  const { store, docStore, projectId, jwksProvider, provider, audit } = deps;
  const limiter = deps.rateLimiter || makeRateLimiter({ limit: 120, windowMs: 60000 });
  return async function fetchHandler(request) {
    const origin = request.headers.get('Origin');
    if (origin && origin !== ALLOWED_ORIGIN) return json({ error: 'Origin not allowed' }, 403);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const { pathname } = new URL(request.url);
    const seg = pathname.split('/').filter(Boolean); // ['builder',...]
    try {
      const auth = await verifyIdTokenWithRefresh(bearerToken(request), { projectId, jwksProvider });
      if (!store) throw new HttpError('builder/not-configured', 'Builder not configured', 503);
      const rl = limiter.check(auth.uid);
      if (!rl.ok) { const e = new HttpError('rate/limited', 'Too many requests', 429);
        e.retryAfterMs = rl.retryAfterMs; throw e; }
      const body = ['POST', 'PATCH'].includes(request.method)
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
      if (pathname === '/builder/invitations' && request.method === 'POST') {
        await requireOwner(store, auth);
        const { token, record } = await createInvitation(store,
          { createdBy: auth.uid, role: body.role, ttlMs: body.ttlMs });
        await log('invitation.create', record.role);
        return json({ invitationToken: token, expiresAt: record.expiresAt, role: record.role }, 201);
      }
      if (pathname === '/builder/invitations/redeem' && request.method === 'POST') {
        const ent = await redeemInvitation(store, body.token,
          { uid: auth.uid, isAnonymous: auth.isAnonymous });
        await log('invitation.redeem', ent.role);
        return json({ ok: true, role: ent.role });
      }
      if (pathname === '/builder/entitlements/revoke' && request.method === 'POST') {
        await requireOwner(store, auth);
        await revokeEntitlement(store, body.uid);
        await log('entitlement.revoke', String(body.uid));
        return json({ ok: true });
      }
      // Everything below requires Builder entitlement, checked per request
      // against server store (stale token claims never trusted).
      await requireBuilder(store, auth);
      if (!docStore && pathname.startsWith('/builder/projects'))
        throw new HttpError('builder/not-configured', 'Project store not configured', 503);

      if (pathname === '/builder/projects' && request.method === 'POST') {
        const p = await createProject(docStore, auth, body);
        await log('project.create', p.id); return json(p, 201);
      }
      if (pathname === '/builder/projects' && request.method === 'GET')
        return json({ projects: await listProjects(docStore, auth) });
      if (seg[1] === 'projects' && seg[2] && seg.length === 3) {
        if (request.method === 'GET') return json(await getProject(docStore, auth, seg[2]));
        if (request.method === 'PATCH') return json(await updateProject(docStore, auth, seg[2], body));
        if (request.method === 'DELETE') {
          const r = await deleteProject(docStore, auth, seg[2], { approval: body.approval });
          await log('project.delete', seg[2]); return json(r);
        }
      }
      if (seg[1] === 'projects' && seg[3] === 'conversations' && seg.length === 4) {
        if (request.method === 'POST')
          return json(await createConversation(docStore, auth, seg[2], body), 201);
        if (request.method === 'GET')
          return json({ conversations: await listConversations(docStore, auth, seg[2]) });
      }
      if (seg[1] === 'projects' && seg[3] === 'conversations' && seg[5] === 'messages'
          && request.method === 'POST') {
        await getProject(docStore, auth, seg[2]);
        const chat = await builderChat({ message: body.message, context: body.context,
          history: body.history, mode: body.mode, agent: body.agent, provider });
        await appendMessage(docStore, auth, seg[2], seg[4],
          { role: 'user', content: body.message });
        const conv = await appendMessage(docStore, auth, seg[2], seg[4],
          { role: 'assistant', content: chat.text, agent: chat.agent });
        return json({ ...chat, conversationId: conv.id });
      }
      if (pathname === '/builder/chat' && request.method === 'POST') {
        sanitizeBuilderContext(body.context || {});
        return json(await builderChat({ message: body.message, context: body.context,
          history: body.history, mode: body.mode, agent: body.agent, provider }));
      }
      if (pathname === '/builder/approvals/check' && request.method === 'POST') {
        if (!SENSITIVE_OPS.includes(body.op))
          throw new HttpError('approval/unknown-op', 'Unknown sensitive operation');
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
