// Builder project + conversation management (offline prep).
// Store interface: { get(path), set(path,data), delete(path), list(coll) }
// Paths: builder/projects/{id}, .../conversations/{id}, builder/profiles/{uid}
import { requireProjectAccess } from './isolation.mjs';
import { HttpError, redactSecrets } from './security.mjs';

export const SENSITIVE_OPS = ['repo.write', 'file.delete', 'migration.destructive',
  'deploy.production', 'secret.change', 'auth.change', 'external.modify'];
const id = () => [...crypto.getRandomValues(new Uint8Array(12))]
  .map((b) => b.toString(16).padStart(2, '0')).join('');

export function memoryDocStore() {
  const docs = new Map();
  return { docs,
    async get(p) { return docs.has(p) ? structuredClone(docs.get(p)) : null; },
    async set(p, d) { docs.set(p, structuredClone(d)); },
    async delete(p) { docs.delete(p); },
    async list(coll) { return [...docs.entries()]
      .filter(([p]) => p.startsWith(coll + '/') && !p.slice(coll.length + 1).includes('/'))
      .map(([p, d]) => ({ id: p.split('/').pop(), data: structuredClone(d) })); } };
}
export function restDocStore(rest) {
  return {
    async get(p) { const s = await rest.getDoc(p); return s.exists ? s.data() : null; },
    set: (p, d) => rest.setDoc(p, d), delete: (p) => rest.deleteDoc(p),
    list: (c) => rest.listDocs(c) };
}

export async function createProject(store, auth, { name, mode = 'learn', techStack = [], requirements = '' } = {}) {
  if (!name || typeof name !== 'string' || name.length > 120)
    throw new HttpError('project/bad-name', 'Project name required (max 120 chars)');
  if (!['learn', 'pro'].includes(mode)) throw new HttpError('project/bad-mode', 'mode must be learn|pro');
  const project = { id: id(), ownerUid: auth.uid, name: redactSecrets(name), mode,
    techStack: (techStack || []).slice(0, 20).map(String),
    requirements: redactSecrets(String(requirements)).slice(0, 8000),
    shares: [], files: [], createdAt: Date.now(), updatedAt: Date.now() };
  await store.set(`builder/projects/${project.id}`, project);
  return project;
}
export async function listProjects(store, auth) {
  const all = await store.list('builder/projects');
  return all.map((d) => d.data).filter((p) =>
    p.ownerUid === auth.uid || (p.shares || []).some((s) => s.uid === auth.uid));
}
export async function getProject(store, auth, projectId) {
  const p = await store.get(`builder/projects/${projectId}`);
  if (!p) throw new HttpError('project/not-found', 'Project not found', 404);
  requireProjectAccess(auth, p); return p;
}
export async function updateProject(store, auth, projectId, patch = {}) {
  const p = await getProject(store, auth, projectId);
  requireProjectAccess(auth, p, { write: true });
  const allowed = ['name', 'mode', 'techStack', 'requirements', 'files'];
  for (const k of allowed) if (patch[k] !== undefined)
    p[k] = typeof patch[k] === 'string' ? redactSecrets(patch[k]) : patch[k];
  if (patch.mode && !['learn', 'pro'].includes(patch.mode))
    throw new HttpError('project/bad-mode', 'mode must be learn|pro');
  p.updatedAt = Date.now();
  await store.set(`builder/projects/${projectId}`, p); return p;
}
export async function deleteProject(store, auth, projectId, { approval } = {}) {
  const p = await getProject(store, auth, projectId);
  if (p.ownerUid !== auth.uid) throw new HttpError('project/owner-only', 'Owner only', 403);
  requireApproval(approval, 'file.delete');
  for (const c of await store.list(`builder/projects/${projectId}/conversations`))
    await store.delete(`builder/projects/${projectId}/conversations/${c.id}`);
  await store.delete(`builder/projects/${projectId}`);
  return { deleted: projectId };
}
export function requireApproval(approval, op) {
  if (!SENSITIVE_OPS.includes(op)) return true;
  if (!approval || approval.op !== op || approval.approved !== true || !approval.approvedBy)
    throw new HttpError('approval/required', `Explicit approval required for ${op}`, 403);
  return true;
}
export async function createConversation(store, auth, projectId, { title = 'New conversation', agent = 'orchestrator' } = {}) {
  await getProject(store, auth, projectId);
  const conv = { id: id(), projectId, title: String(title).slice(0, 120), agent,
    messages: [], createdAt: Date.now(), updatedAt: Date.now() };
  await store.set(`builder/projects/${projectId}/conversations/${conv.id}`, conv);
  return conv;
}
export async function appendMessage(store, auth, projectId, convId, { role, content, agent = null }) {
  await getProject(store, auth, projectId);
  const path = `builder/projects/${projectId}/conversations/${convId}`;
  const conv = await store.get(path);
  if (!conv) throw new HttpError('conversation/not-found', 'Conversation not found', 404);
  if (!['user', 'assistant', 'system'].includes(role))
    throw new HttpError('conversation/bad-role', 'Bad role');
  conv.messages.push({ role, content: redactSecrets(String(content)).slice(0, 16000),
    agent, at: Date.now() });
  conv.messages = conv.messages.slice(-200); conv.updatedAt = Date.now();
  await store.set(path, conv); return conv;
}
export async function listConversations(store, auth, projectId) {
  await getProject(store, auth, projectId);
  return (await store.list(`builder/projects/${projectId}/conversations`)).map((d) => d.data);
}
