// Audit serialization over a doc store (offline prep).
// Single-writer queue in-process + head-pointer doc; production also uses
// Firestore transaction on platform/auditHead (see firestore-rest runTransaction).
// Limitation: privileged Admin/console access can rewrite + rehash;
// tamper-evident vs outsiders, not tamper-proof vs insiders. Anchor head
// hash externally on a schedule before launch.
import { appendAudit, verifyAuditChain } from './isolation.mjs';
export function makeAuditService(store) {
  let chain = null; let tail = Promise.resolve();
  async function load() {
    if (chain) return chain;
    const head = await store.get('platform/auditHead');
    chain = head?.entries ? structuredClone(head.entries) : [];
    return chain;
  }
  return {
    append(entry) {
      const run = tail.then(async () => {
        const c = await load();
        const e = await appendAudit(c, entry);
        await store.set('platform/auditHead', { entries: c, headHash: e.hash, updatedAt: Date.now() });
        return e;
      });
      tail = run.catch(() => {}); return run;
    },
    async verify() { return verifyAuditChain(await load()); },
    async entries() { return structuredClone(await load()); },
  };
}
