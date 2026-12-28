// Firestore REST production adapter (offline-prepared, NOT deployed).
// Injectable fetch + token provider so every path is testable offline.
// Production token provider: service-account OAuth2 (Worker secret);
// NEVER embed credentials in code. REST API: firestore.googleapis.com/v1
// projects/{p}/databases/(default)/documents/{path}
// Transactions: :beginTransaction / :commit / :rollback.
export function encodeValue(v) {
  if (v === null) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  if (typeof v === 'object') return { mapValue: { fields: encodeFields(v) } };
  throw new Error(`Unsupported Firestore value: ${typeof v}`);
}
export const encodeFields = (obj) => Object.fromEntries(
  Object.entries(obj).filter(([, v]) => v !== undefined).map(([k, v]) => [k, encodeValue(v)]));
export function decodeValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeValue);
  if ('mapValue' in v) return decodeFields(v.mapValue.fields || {});
  return null;
}
export const decodeFields = (fields) => Object.fromEntries(
  Object.entries(fields || {}).map(([k, v]) => [k, decodeValue(v)]));

export class FirestoreRest {
  constructor({ projectId, fetchImpl = fetch, tokenProvider }) {
    if (!projectId) throw new Error('projectId required');
    this.projectId = projectId; this.fetchImpl = fetchImpl; this.tokenProvider = tokenProvider;
    this.base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
  }
  docName(path) { return `projects/${this.projectId}/databases/(default)/documents/${path}`; }
  async #call(url, opts = {}) {
    const token = this.tokenProvider ? await this.tokenProvider() : null;
    const res = await this.fetchImpl(url, { ...opts, headers: {
      'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers || {}) } });
    if (res.status === 404) return null;
    if (!res.ok) { const e = new Error(`Firestore REST ${res.status}`); e.status = res.status; throw e; }
    return res.status === 204 ? {} : res.json();
  }
  async getDoc(path, transaction) {
    const q = transaction ? `?transaction=${encodeURIComponent(transaction)}` : '';
    const doc = await this.#call(`${this.base}/${path}${q}`);
    return doc ? { exists: true, data: () => decodeFields(doc.fields), name: doc.name }
               : { exists: false, data: () => null };
  }
  async setDoc(path, data) {
    return this.#call(`${this.base}/${path}`, { method: 'PATCH',
      body: JSON.stringify({ fields: encodeFields(data) }) });
  }
  async deleteDoc(path) { return this.#call(`${this.base}/${path}`, { method: 'DELETE' }); }
  async listDocs(collectionPath, { pageSize = 100 } = {}) {
    const out = []; let pageToken = '';
    do {
      const q = `?pageSize=${pageSize}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
      const page = await this.#call(`${this.base}/${collectionPath}${q}`);
      for (const d of page?.documents || [])
        out.push({ id: d.name.split('/').pop(), data: decodeFields(d.fields), name: d.name });
      pageToken = page?.nextPageToken || '';
    } while (pageToken);
    return out;
  }
  // Transaction contract matching src/firestore-store.mjs db shape:
  // db.doc(path) -> {get()}, db.runTransaction(fn(tx{get,update,set}))
  doc(path) { return { path, get: () => this.getDoc(path) }; }
  async runTransaction(fn) {
    const begin = await this.#call(`${this.base}:beginTransaction`, {
      method: 'POST', body: JSON.stringify({ options: { readWrite: {} } }) });
    const transaction = begin.transaction;
    const writes = [];
    const tx = {
      get: (ref) => this.getDoc(ref.path, transaction),
      update: (ref, data) => writes.push({ update: { name: this.docName(ref.path),
        fields: encodeFields(data) }, updateMask: { fieldPaths: Object.keys(data) } }),
      set: (ref, data) => writes.push({ update: { name: this.docName(ref.path),
        fields: encodeFields(data) } }),
      delete: (ref) => writes.push({ delete: this.docName(ref.path) }),
    };
    try {
      const result = await fn(tx);
      await this.#call(`${this.base}:commit`, { method: 'POST',
        body: JSON.stringify({ transaction, writes }) });
      return result;
    } catch (e) {
      await this.#call(`${this.base}:rollback`, { method: 'POST',
        body: JSON.stringify({ transaction }) }).catch(() => {});
      throw e;
    }
  }
  // Store interface used by invitations/projects (getInvite etc.)
  asStore() {
    const get = async (p) => { const s = await this.getDoc(p); return s.exists ? s.data() : null; };
    return {
      getInvite: (h) => get(`platform/invitations/${h}`),
      putInvite: (h, r) => this.setDoc(`platform/invitations/${h}`, r),
      getEntitlement: (uid) => get(`platform/entitlements/${uid}`),
      putEntitlement: (uid, r) => this.setDoc(`platform/entitlements/${uid}`, r),
    };
  }
}
