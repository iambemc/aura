// Aura Companion functional features (offline/branch prep — NOT deployed).
//
// Scope: journal, memory profile, memory log, important dates, remembrance
// wall, report/block, account settings, export, and account-deletion
// integration. This module does NOT touch the Companion worker, its
// SYSTEM_PROMPT, or its crisis behaviour; chat goes through
// src/companion-client.mjs to the worker proxy contract (POST /chat).
//
// Store adapter (injectable): { get(path), set(path, data), delete(path),
// list(collectionPath) -> [{ id, data }] } — the same interface as
// src/projects.mjs. Use createInMemoryStore() for tests/offline and
// firestoreRestStore(rest) / normalizeStore(new FirestoreRest(...)) for
// Firestore REST compatibility (src/firestore-rest.mjs). No credentials
// live here; the REST adapter's token provider is wired by the caller.
//
// Privacy model: journal / memory profile / memory log / blocked authors
// live under artifacts/{appId}/users/{uid}/… and are private by default
// (owner-only; every method checks auth.uid against the target owner).
// The remembrance wall is the only shared surface (signed-in read), and
// reports are write-only for clients in firestore.rules.draft — listing
// reports therefore assumes a trusted store (server/worker). A direct
// Firestore client cannot read reports back, so production clients must
// either keep reported post ids locally or go through a server endpoint;
// block-based hiding works client-side (blockedAuthors is owner-readable).
//
// Stored documents conform to the field allowlists in
// firestore.rules.draft, so `visibility`/`id` on returned objects are
// derived annotations, never stored fields (journal `id` excepted: the
// rules allow it and the live app writes it).
import { memoryDocStore, restDocStore } from './projects.mjs';
import { executeDeletion } from './account-deletion.mjs';
import { HttpError, redactSecrets } from './security.mjs';

export const DEFAULT_APP_ID = 'default-grief-support-app';

// Builder-only keys must never enter Companion data/context (isolation).
export const BUILDER_FIELDS = ['projectId', 'projectName', 'projectFiles',
  'repository', 'agentRuns', 'codebase', 'techStack', 'requirements',
  'shareUids', 'entitlement', 'invitationToken'];

export const createInMemoryStore = () => memoryDocStore();
export const firestoreRestStore = (rest) => restDocStore(rest);
// Accept either the doc-store interface or a FirestoreRest instance.
export function normalizeStore(store) {
  if (!store) throw new HttpError('companion/no-store', 'Store adapter required', 500);
  if (typeof store.get === 'function' && typeof store.list === 'function') return store;
  if (typeof store.getDoc === 'function' && typeof store.listDocs === 'function')
    return restDocStore(store);
  throw new HttpError('companion/bad-store',
    'Store must implement {get,set,delete,list} or be a FirestoreRest instance', 500);
}

const randomId = () => [...crypto.getRandomValues(new Uint8Array(12))]
  .map((b) => b.toString(16).padStart(2, '0')).join('');

// ---------- validation helpers ----------
function requireAuth(auth) {
  const uid = auth?.uid;
  if (typeof uid !== 'string' || !uid || uid.length > 128 || /[/\s]/.test(uid))
    throw new HttpError('companion/unauthenticated', 'Sign-in required', 401);
  return uid;
}
function requireOwner(auth, ownerUid) {
  const uid = requireAuth(auth);
  const target = ownerUid ?? uid;
  if (target !== uid)
    throw new HttpError('companion/forbidden', 'Private data is owner-only', 403);
  return uid;
}
function rejectUnknown(input, allowed, label) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new HttpError('companion/bad-input', `${label} must be an object`);
  for (const k of Object.keys(input)) {
    if (BUILDER_FIELDS.includes(k)) {
      const e = new HttpError('isolation/cross-context',
        `Companion ${label} must not contain Builder field ${k}`);
      throw e;
    }
    if (!allowed.includes(k))
      throw new HttpError('companion/unknown-field', `Unknown ${label} field: ${k}`);
  }
}
function str(value, { field, max, required = false, trim = true } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new HttpError('companion/bad-input', `${field} is required`);
    return undefined;
  }
  if (typeof value !== 'string')
    throw new HttpError('companion/bad-input', `${field} must be a string`);
  const v = trim ? value.trim() : value;
  if (required && !v) throw new HttpError('companion/bad-input', `${field} is required`);
  if (v.length > max)
    throw new HttpError('companion/too-long', `${field} exceeds ${max} characters`);
  return v;
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isValidDateOnly(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
function dateOnly(value, field, { required = false } = {}) {
  const v = str(value, { field, max: 10, required });
  if (v === undefined || v === '') return v;
  if (!isValidDateOnly(v))
    throw new HttpError('companion/bad-date', `${field} must be a real YYYY-MM-DD date`);
  return v;
}
const notFound = (what) => new HttpError('companion/not-found', `${what} not found`, 404);

// ---------- important dates (pure calculation) ----------
// Dates are YYYY-MM-DD, compared as UTC calendar days. Callers who want
// local-day semantics pass `from` as their local YYYY-MM-DD string.
// Recurring Feb 29 dates fall on Feb 28 in non-leap years.
function toUtcDay(from) {
  if (typeof from === 'string') {
    if (!isValidDateOnly(from)) throw new HttpError('companion/bad-date', 'from must be YYYY-MM-DD');
    const [y, m, d] = from.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  }
  const dt = from instanceof Date ? from : new Date(from ?? Date.now());
  if (Number.isNaN(dt.getTime())) throw new HttpError('companion/bad-date', 'Invalid from date');
  return Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
}
const fmtDay = (ms) => new Date(ms).toISOString().slice(0, 10);
function recurringCandidate(month, day, year) {
  // Feb 29 -> Feb 28 when `year` is not a leap year.
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCMonth() !== month - 1) return Date.UTC(year, 1, 28);
  return dt.getTime();
}
export function computeUpcomingDates(entries, { from, withinDays = 365, limit = 50 } = {}) {
  const start = toUtcDay(from);
  const out = [];
  for (const e of entries || []) {
    if (!e || !isValidDateOnly(e.date)) continue;
    const [y, m, d] = e.date.split('-').map(Number);
    let next;
    if (e.recurring === false) {
      next = Date.UTC(y, m - 1, d);
      if (next < start) continue; // one-off dates in the past are done
    } else {
      const year = new Date(start).getUTCFullYear();
      next = recurringCandidate(m, d, year);
      if (next < start) next = recurringCandidate(m, d, year + 1);
    }
    const daysUntil = Math.round((next - start) / 86400000);
    if (daysUntil > withinDays) continue;
    out.push({ id: e.id ?? null, label: e.label, kind: e.kind || 'important',
      source: e.source || 'importantDates', date: e.date,
      recurring: e.recurring !== false, nextDate: fmtDay(next), daysUntil,
      isToday: daysUntil === 0 });
  }
  out.sort((a, b) => a.daysUntil - b.daysUntil || a.label.localeCompare(b.label));
  return out.slice(0, limit);
}
function profileDerivedDates(profile) {
  if (!profile) return [];
  const name = profile.lovedOneName || 'Your loved one';
  const derived = [];
  if (profile.birthday) derived.push({ label: `${name}'s birthday`, date: profile.birthday, kind: 'birthday', source: 'memoryProfile', recurring: true });
  if (profile.passingDate) derived.push({ label: `Anniversary of ${name}'s passing`, date: profile.passingDate, kind: 'passing', source: 'memoryProfile', recurring: true });
  if (profile.anniversary) derived.push({ label: 'Anniversary', date: profile.anniversary, kind: 'anniversary', source: 'memoryProfile', recurring: true });
  return derived;
}

// ---------- account settings defaults ----------
export const DEFAULT_PREFERENCES = Object.freeze({
  theme: 'system', voiceEnabled: true, speakReplies: false,
  notificationsEnabled: false, dateRemindersEnabled: true,
  reminderDaysBefore: 7, language: 'en',
});
function validatePreferences(prefs) {
  rejectUnknown(prefs, Object.keys(DEFAULT_PREFERENCES), 'preferences');
  const out = {};
  for (const [k, v] of Object.entries(prefs)) {
    if (k === 'theme' && !['system', 'light', 'dark'].includes(v))
      throw new HttpError('companion/bad-input', 'theme must be system|light|dark');
    else if (['voiceEnabled', 'speakReplies', 'notificationsEnabled', 'dateRemindersEnabled'].includes(k)
        && typeof v !== 'boolean')
      throw new HttpError('companion/bad-input', `${k} must be boolean`);
    else if (k === 'reminderDaysBefore' && (!Number.isInteger(v) || v < 0 || v > 30))
      throw new HttpError('companion/bad-input', 'reminderDaysBefore must be an integer 0-30');
    else if (k === 'language') { out[k] = str(v, { field: 'language', max: 20, required: true }); continue; }
    out[k] = v;
  }
  return out;
}

const PROFILE_FIELDS = ['lovedOneName', 'relationship', 'birthday', 'passingDate',
  'anniversary', 'supportPreferences', 'remember', 'importantDates'];
const DATE_KINDS = ['important', 'birthday', 'passing', 'anniversary', 'holiday', 'other'];

export class CompanionFeatures {
  constructor({ store, appId = DEFAULT_APP_ID, now = () => Date.now(), idGen = randomId } = {}) {
    this.store = normalizeStore(store);
    this.appId = appId; this.now = now; this.idGen = idGen;
  }
  #userColl(uid, name) { return `artifacts/${this.appId}/users/${uid}/${name}`; }
  #wallColl() { return `artifacts/${this.appId}/public/data/remembranceWall`; }
  #reportsColl() { return `artifacts/${this.appId}/public/data/reports`; }
  #profilePath(uid) { return `${this.#userColl(uid, 'memoryProfile')}/profile`; }

  // ----- journal (private) -----
  async createJournalEntry(auth, input = {}) {
    const uid = requireOwner(auth, input.ownerUid);
    rejectUnknown(input, ['title', 'content', 'ownerUid'], 'journal entry');
    const entry = { id: this.idGen(),
      title: str(input.title, { field: 'title', max: 300 }) ?? '',
      content: str(input.content, { field: 'content', max: 20000, required: true, trim: false }),
      timestamp: this.now() };
    if (!entry.content.trim()) throw new HttpError('companion/bad-input', 'content is required');
    await this.store.set(`${this.#userColl(uid, 'journalEntries')}/${entry.id}`, entry);
    return { ...entry, visibility: 'private' };
  }
  async listJournalEntries(auth, { ownerUid, limit = 100 } = {}) {
    const uid = requireOwner(auth, ownerUid);
    const docs = await this.store.list(this.#userColl(uid, 'journalEntries'));
    return docs.map((d) => ({ ...d.data, id: d.data.id || d.id, visibility: 'private' }))
      .sort((a, b) => b.timestamp - a.timestamp).slice(0, Math.min(limit, 500));
  }
  async getJournalEntry(auth, entryId, { ownerUid } = {}) {
    const uid = requireOwner(auth, ownerUid);
    const data = await this.store.get(`${this.#userColl(uid, 'journalEntries')}/${entryId}`);
    if (!data) throw notFound('Journal entry');
    return { ...data, id: data.id || entryId, visibility: 'private' };
  }
  async updateJournalEntry(auth, entryId, patch = {}) {
    const uid = requireOwner(auth, patch.ownerUid);
    rejectUnknown(patch, ['title', 'content', 'ownerUid'], 'journal entry');
    const path = `${this.#userColl(uid, 'journalEntries')}/${entryId}`;
    const existing = await this.store.get(path);
    if (!existing) throw notFound('Journal entry');
    // timestamp is the creation time and is preserved (rules have no updatedAt).
    const entry = { ...existing, id: existing.id || entryId,
      ...(patch.title !== undefined ? { title: str(patch.title, { field: 'title', max: 300 }) } : {}),
      ...(patch.content !== undefined
        ? { content: str(patch.content, { field: 'content', max: 20000, required: true, trim: false }) } : {}) };
    await this.store.set(path, entry);
    return { ...entry, visibility: 'private' };
  }
  async deleteJournalEntry(auth, entryId, { ownerUid } = {}) {
    const uid = requireOwner(auth, ownerUid);
    const path = `${this.#userColl(uid, 'journalEntries')}/${entryId}`;
    if (!(await this.store.get(path))) throw notFound('Journal entry');
    await this.store.delete(path);
    return { deleted: entryId };
  }

  // ----- memory profile + important dates (private) -----
  #validateImportantDates(dates) {
    if (dates === undefined) return undefined;
    if (!Array.isArray(dates) || dates.length > 50)
      throw new HttpError('companion/bad-input', 'importantDates must be an array of at most 50');
    return dates.map((d) => {
      rejectUnknown(d, ['id', 'label', 'date', 'recurring', 'kind', 'note'], 'important date');
      const kind = d.kind ?? 'important';
      if (!DATE_KINDS.includes(kind))
        throw new HttpError('companion/bad-input', `kind must be one of ${DATE_KINDS.join('|')}`);
      if (d.recurring !== undefined && typeof d.recurring !== 'boolean')
        throw new HttpError('companion/bad-input', 'recurring must be boolean');
      return { id: typeof d.id === 'string' && d.id ? d.id : this.idGen(),
        label: str(d.label, { field: 'label', max: 120, required: true }),
        date: dateOnly(d.date, 'date', { required: true }),
        recurring: d.recurring !== false, kind,
        ...(d.note !== undefined ? { note: str(d.note, { field: 'note', max: 500 }) } : {}) };
    });
  }
  #validateProfile(input, existing) {
    rejectUnknown(input, [...PROFILE_FIELDS, 'ownerUid'], 'memory profile');
    const merged = { ...(existing || {}) };
    for (const f of PROFILE_FIELDS) if (input[f] !== undefined) merged[f] = input[f];
    const profile = {
      lovedOneName: str(merged.lovedOneName, { field: 'lovedOneName', max: 200, required: true }),
      relationship: str(merged.relationship, { field: 'relationship', max: 200 }) ?? '',
      birthday: dateOnly(merged.birthday, 'birthday') ?? '',
      passingDate: dateOnly(merged.passingDate, 'passingDate') ?? '',
      anniversary: dateOnly(merged.anniversary, 'anniversary') ?? '',
      supportPreferences: merged.supportPreferences ?? '',
      remember: merged.remember ?? '',
      importantDates: this.#validateImportantDates(merged.importantDates) ?? [],
      updatedAt: this.now(),
    };
    for (const f of ['supportPreferences', 'remember']) {
      const v = profile[f];
      const ok = typeof v === 'string' ? v.length <= 2000
        : Array.isArray(v) && v.length <= 50 && v.every((x) => typeof x === 'string' && x.length <= 500);
      if (!ok) throw new HttpError('companion/bad-input', `${f} must be a string or list of short strings`);
    }
    return profile;
  }
  async getMemoryProfile(auth, { ownerUid } = {}) {
    const uid = requireOwner(auth, ownerUid);
    const data = await this.store.get(this.#profilePath(uid));
    return data ? { ...data, visibility: 'private' } : null;
  }
  async setMemoryProfile(auth, input = {}) {
    const uid = requireOwner(auth, input.ownerUid);
    const profile = this.#validateProfile(input, null);
    await this.store.set(this.#profilePath(uid), profile);
    return { ...profile, visibility: 'private' };
  }
  async updateMemoryProfile(auth, patch = {}) {
    const uid = requireOwner(auth, patch.ownerUid);
    const existing = await this.store.get(this.#profilePath(uid));
    const profile = this.#validateProfile(patch, existing);
    await this.store.set(this.#profilePath(uid), profile);
    return { ...profile, visibility: 'private' };
  }
  async deleteMemoryProfile(auth, { ownerUid } = {}) {
    const uid = requireOwner(auth, ownerUid);
    if (!(await this.store.get(this.#profilePath(uid)))) throw notFound('Memory profile');
    await this.store.delete(this.#profilePath(uid));
    return { deleted: 'profile' };
  }
  async listImportantDates(auth, { ownerUid } = {}) {
    const profile = await this.getMemoryProfile(auth, { ownerUid });
    return profile?.importantDates ?? [];
  }
  async addImportantDate(auth, input = {}) {
    const uid = requireOwner(auth, input.ownerUid);
    const { ownerUid, ...date } = input;
    const profile = await this.store.get(this.#profilePath(uid));
    if (!profile) throw new HttpError('companion/profile-required',
      'Create a memory profile before adding important dates', 409);
    const [validated] = this.#validateImportantDates([date]);
    const updated = { ...profile, importantDates: [...(profile.importantDates || []), validated],
      updatedAt: this.now() };
    if (updated.importantDates.length > 50)
      throw new HttpError('companion/bad-input', 'importantDates is capped at 50');
    await this.store.set(this.#profilePath(uid), updated);
    return validated;
  }
  async updateImportantDate(auth, dateId, patch = {}) {
    const uid = requireOwner(auth, patch.ownerUid);
    const { ownerUid, ...rest } = patch;
    const profile = await this.store.get(this.#profilePath(uid));
    const dates = profile?.importantDates || [];
    const idx = dates.findIndex((d) => d.id === dateId);
    if (idx < 0) throw notFound('Important date');
    const [validated] = this.#validateImportantDates([{ ...dates[idx], ...rest, id: dateId }]);
    dates[idx] = validated;
    await this.store.set(this.#profilePath(uid),
      { ...profile, importantDates: dates, updatedAt: this.now() });
    return validated;
  }
  async removeImportantDate(auth, dateId, { ownerUid } = {}) {
    const uid = requireOwner(auth, ownerUid);
    const profile = await this.store.get(this.#profilePath(uid));
    const dates = profile?.importantDates || [];
    if (!dates.some((d) => d.id === dateId)) throw notFound('Important date');
    await this.store.set(this.#profilePath(uid), { ...profile,
      importantDates: dates.filter((d) => d.id !== dateId), updatedAt: this.now() });
    return { deleted: dateId };
  }
  async upcomingImportantDates(auth, { ownerUid, from, withinDays = 365, limit = 50 } = {}) {
    const profile = await this.getMemoryProfile(auth, { ownerUid });
    if (!profile) return [];
    const entries = [...(profile.importantDates || []), ...profileDerivedDates(profile)];
    return computeUpcomingDates(entries, { from: from ?? new Date(this.now()), withinDays, limit });
  }

  // ----- memory log (private) -----
  async createMemoryLogEntry(auth, input = {}) {
    const uid = requireOwner(auth, input.ownerUid);
    rejectUnknown(input, ['title', 'story', 'memoryDate', 'ownerUid'], 'memory log entry');
    const entry = { title: str(input.title, { field: 'title', max: 300, required: true }),
      story: str(input.story, { field: 'story', max: 20000, required: true, trim: false }),
      memoryDate: dateOnly(input.memoryDate, 'memoryDate') ?? '',
      timestamp: this.now() };
    const id = this.idGen();
    await this.store.set(`${this.#userColl(uid, 'memoryLog')}/${id}`, entry);
    return { ...entry, id, visibility: 'private' };
  }
  async listMemoryLog(auth, { ownerUid, limit = 100 } = {}) {
    const uid = requireOwner(auth, ownerUid);
    const docs = await this.store.list(this.#userColl(uid, 'memoryLog'));
    return docs.map((d) => ({ ...d.data, id: d.id, visibility: 'private' }))
      .sort((a, b) => b.timestamp - a.timestamp).slice(0, Math.min(limit, 500));
  }
  async getMemoryLogEntry(auth, entryId, { ownerUid } = {}) {
    const uid = requireOwner(auth, ownerUid);
    const data = await this.store.get(`${this.#userColl(uid, 'memoryLog')}/${entryId}`);
    if (!data) throw notFound('Memory log entry');
    return { ...data, id: entryId, visibility: 'private' };
  }
  async updateMemoryLogEntry(auth, entryId, patch = {}) {
    const uid = requireOwner(auth, patch.ownerUid);
    rejectUnknown(patch, ['title', 'story', 'memoryDate', 'ownerUid'], 'memory log entry');
    const path = `${this.#userColl(uid, 'memoryLog')}/${entryId}`;
    const existing = await this.store.get(path);
    if (!existing) throw notFound('Memory log entry');
    const entry = { ...existing,
      ...(patch.title !== undefined ? { title: str(patch.title, { field: 'title', max: 300, required: true }) } : {}),
      ...(patch.story !== undefined ? { story: str(patch.story, { field: 'story', max: 20000, required: true, trim: false }) } : {}),
      ...(patch.memoryDate !== undefined ? { memoryDate: dateOnly(patch.memoryDate, 'memoryDate') ?? '' } : {}) };
    await this.store.set(path, entry);
    return { ...entry, id: entryId, visibility: 'private' };
  }
  async deleteMemoryLogEntry(auth, entryId, { ownerUid } = {}) {
    const uid = requireOwner(auth, ownerUid);
    const path = `${this.#userColl(uid, 'memoryLog')}/${entryId}`;
    if (!(await this.store.get(path))) throw notFound('Memory log entry');
    await this.store.delete(path);
    return { deleted: entryId };
  }

  // ----- remembrance wall (shared, signed-in) + report/block -----
  async #hiddenFor(uid) {
    const [blocked, reports] = await Promise.all([
      this.store.list(this.#userColl(uid, 'blockedAuthors')),
      this.store.list(this.#reportsColl()).catch(() => []), // client rules: reports unreadable
    ]);
    return { blockedAuthors: new Set(blocked.map((d) => d.data.blockedUid || d.id)),
      reportedPostIds: new Set(reports.filter((d) => d.data.reporterId === uid).map((d) => d.data.postId)) };
  }
  #wallView(id, data) { return { ...data, id, visibility: 'community' }; }
  async createWallPost(auth, input = {}) {
    const uid = requireAuth(auth);
    rejectUnknown(input, ['content'], 'wall post');
    const content = redactSecrets(str(input.content, { field: 'content', max: 5000, required: true }));
    const post = { content, hearts: 0, timestamp: this.now(), authorId: uid };
    const id = this.idGen();
    await this.store.set(`${this.#wallColl()}/${id}`, post);
    return this.#wallView(id, post);
  }
  async listWallPosts(auth, { limit = 50 } = {}) {
    const uid = requireAuth(auth);
    const { blockedAuthors, reportedPostIds } = await this.#hiddenFor(uid);
    const docs = await this.store.list(this.#wallColl());
    return docs.filter((d) => d.data.authorId === uid
        || (!blockedAuthors.has(d.data.authorId) && !reportedPostIds.has(d.id)))
      .map((d) => this.#wallView(d.id, d.data))
      .sort((a, b) => b.timestamp - a.timestamp).slice(0, Math.min(limit, 200));
  }
  async getWallPost(auth, postId) {
    const uid = requireAuth(auth);
    const data = await this.store.get(`${this.#wallColl()}/${postId}`);
    if (!data) throw notFound('Wall post');
    if (data.authorId !== uid) {
      const { blockedAuthors, reportedPostIds } = await this.#hiddenFor(uid);
      if (blockedAuthors.has(data.authorId) || reportedPostIds.has(postId))
        throw notFound('Wall post'); // hidden for this viewer; do not leak
    }
    return this.#wallView(postId, data);
  }
  async updateWallPost(auth, postId, patch = {}) {
    const uid = requireAuth(auth);
    rejectUnknown(patch, ['content'], 'wall post');
    const path = `${this.#wallColl()}/${postId}`;
    const existing = await this.store.get(path);
    if (!existing) throw notFound('Wall post');
    if (existing.authorId !== uid)
      throw new HttpError('companion/forbidden', 'Only the author can edit this post', 403);
    const post = { ...existing,
      content: redactSecrets(str(patch.content, { field: 'content', max: 5000, required: true })) };
    await this.store.set(path, post);
    return this.#wallView(postId, post);
  }
  async deleteWallPost(auth, postId) {
    const uid = requireAuth(auth);
    const path = `${this.#wallColl()}/${postId}`;
    const existing = await this.store.get(path);
    if (!existing) throw notFound('Wall post');
    if (existing.authorId !== uid)
      throw new HttpError('companion/forbidden', 'Only the author can delete this post', 403);
    await this.store.delete(path);
    return { deleted: postId };
  }
  async heartWallPost(auth, postId) {
    await this.getWallPost(auth, postId); // visibility/block/report check
    const path = `${this.#wallColl()}/${postId}`;
    const existing = await this.store.get(path);
    // NOTE: rules allow hearts+1 with no per-user record, so repeat hearts
    // are possible until a hearts subcollection is added (documented gap).
    const post = { ...existing, hearts: (existing.hearts || 0) + 1 };
    await this.store.set(path, post);
    return this.#wallView(postId, post);
  }
  async reportWallPost(auth, postId, input = {}) {
    const uid = requireAuth(auth);
    rejectUnknown(input, ['reason'], 'report');
    const post = await this.store.get(`${this.#wallColl()}/${postId}`);
    if (!post) throw notFound('Wall post');
    if (post.authorId === uid)
      throw new HttpError('companion/bad-input', 'You cannot report your own post');
    const report = { postId, postAuthorId: post.authorId, reporterId: uid,
      reason: redactSecrets(str(input.reason, { field: 'reason', max: 1000 }) ?? ''),
      timestamp: this.now() };
    const id = `${uid}_${postId}`; // deterministic: one report per user per post
    await this.store.set(`${this.#reportsColl()}/${id}`, report);
    return { ...report, id, hiddenForReporter: true };
  }
  async blockAuthor(auth, blockedUid) {
    const uid = requireAuth(auth);
    if (typeof blockedUid !== 'string' || !blockedUid || /[/\s]/.test(blockedUid))
      throw new HttpError('companion/bad-input', 'blockedUid is required');
    if (blockedUid === uid)
      throw new HttpError('companion/bad-input', 'You cannot block yourself');
    const record = { blockedUid, timestamp: this.now() };
    await this.store.set(`${this.#userColl(uid, 'blockedAuthors')}/${blockedUid}`, record);
    return record;
  }
  async unblockAuthor(auth, blockedUid) {
    const uid = requireAuth(auth);
    const path = `${this.#userColl(uid, 'blockedAuthors')}/${blockedUid}`;
    if (!(await this.store.get(path))) throw notFound('Blocked author');
    await this.store.delete(path);
    return { unblocked: blockedUid };
  }
  async listBlockedAuthors(auth, { ownerUid } = {}) {
    const uid = requireOwner(auth, ownerUid);
    const docs = await this.store.list(this.#userColl(uid, 'blockedAuthors'));
    return docs.map((d) => ({ blockedUid: d.data.blockedUid || d.id, timestamp: d.data.timestamp }));
  }

  // ----- account settings (platform/users/{uid}; no role field, ever) -----
  async getSettings(auth, { ownerUid } = {}) {
    const uid = requireOwner(auth, ownerUid);
    const data = await this.store.get(`platform/users/${uid}`);
    return { uid, displayName: data?.displayName ?? '',
      preferences: { ...DEFAULT_PREFERENCES, ...(data?.preferences || {}) },
      createdAt: data?.createdAt ?? null };
  }
  async updateSettings(auth, patch = {}) {
    const uid = requireOwner(auth, patch.ownerUid);
    rejectUnknown(patch, ['displayName', 'preferences', 'ownerUid'], 'account settings');
    const existing = await this.store.get(`platform/users/${uid}`);
    const doc = { displayName: patch.displayName !== undefined
        ? str(patch.displayName, { field: 'displayName', max: 200 }) : (existing?.displayName ?? ''),
      createdAt: existing?.createdAt ?? this.now(),
      preferences: { ...(existing?.preferences || {}),
        ...(patch.preferences !== undefined ? validatePreferences(patch.preferences) : {}) } };
    await this.store.set(`platform/users/${uid}`, doc);
    return this.getSettings(auth);
  }

  // ----- user-controlled export / deletion -----
  async exportMyData(auth, { ownerUid } = {}) {
    const uid = requireOwner(auth, ownerUid);
    const [journalEntries, memoryProfile, memoryLog, blockedAuthors, settings, wall, reports] =
      await Promise.all([
        this.listJournalEntries(auth, { limit: 500 }),
        this.getMemoryProfile(auth),
        this.listMemoryLog(auth, { limit: 500 }),
        this.listBlockedAuthors(auth),
        this.getSettings(auth),
        this.store.list(this.#wallColl()),
        this.store.list(this.#reportsColl()).catch(() => []),
      ]);
    return { exportedAt: new Date(this.now()).toISOString(), uid, settings,
      journalEntries, memoryProfile, memoryLog,
      importantDates: memoryProfile?.importantDates ?? [],
      blockedAuthors,
      wallPosts: wall.filter((d) => d.data.authorId === uid).map((d) => this.#wallView(d.id, d.data)),
      reportsMade: reports.filter((d) => d.data.reporterId === uid)
        .map((d) => ({ ...d.data, id: d.id })) };
  }
  // Deletes the user's wall posts + reports touching them (the part
  // executeDeletion's plan names but does not execute), then delegates
  // Companion collections + Builder + platform to executeDeletion.
  // Firebase Auth user deletion stays a live-only step (authUserPending).
  async deleteAccount(auth, { ownerUid, confirm, listOwnedProjects } = {}) {
    const uid = requireOwner(auth, ownerUid);
    if (confirm !== 'DELETE')
      throw new HttpError('companion/confirm-required',
        'Account deletion requires confirm: "DELETE"', 400);
    const warnings = [];
    const deletedExtra = [];
    const wall = await this.store.list(this.#wallColl()).catch(() => []);
    const myPostIds = new Set(wall.filter((d) => d.data.authorId === uid).map((d) => d.id));
    for (const postId of myPostIds) {
      await this.store.delete(`${this.#wallColl()}/${postId}`);
      deletedExtra.push(`${this.#wallColl()}/${postId}`);
    }
    const reports = await this.store.list(this.#reportsColl()).catch(() => []);
    for (const r of reports)
      if (r.data.reporterId === uid || myPostIds.has(r.data.postId)) {
        await this.store.delete(`${this.#reportsColl()}/${r.id}`);
        deletedExtra.push(`${this.#reportsColl()}/${r.id}`);
      }
    let projects = listOwnedProjects;
    if (!projects) {
      projects = async (u) => {
        try {
          const all = await this.store.list('builder/projects');
          return all.map((d) => ({ id: d.id, ...d.data })).filter((p) => p.ownerUid === u);
        } catch { warnings.push('builder/projects could not be listed; Builder projects not deleted'); return []; }
      };
    }
    const result = await executeDeletion(this.store, uid,
      { appId: this.appId, listOwnedProjects: projects });
    return { uid, deleted: [...deletedExtra, ...result.deleted],
      retained: result.retained, authUserPending: result.authUserPending, warnings };
  }
  // Companion-only wipe (keeps account/settings): user-controlled delete.
  async clearCompanionData(auth, { ownerUid, confirm } = {}) {
    const uid = requireOwner(auth, ownerUid);
    if (confirm !== 'DELETE')
      throw new HttpError('companion/confirm-required',
        'Clearing Companion data requires confirm: "DELETE"', 400);
    const deleted = [];
    for (const coll of ['journalEntries', 'memoryProfile', 'memoryLog', 'blockedAuthors']) {
      const path = this.#userColl(uid, coll);
      for (const d of await this.store.list(path)) {
        await this.store.delete(`${path}/${d.id}`); deleted.push(`${path}/${d.id}`);
      }
    }
    const wall = await this.store.list(this.#wallColl()).catch(() => []);
    for (const d of wall) if (d.data.authorId === uid) {
      await this.store.delete(`${this.#wallColl()}/${d.id}`);
      deleted.push(`${this.#wallColl()}/${d.id}`);
    }
    return { uid, deleted };
  }
}

export const createCompanionFeatures = (opts) => new CompanionFeatures(opts);
