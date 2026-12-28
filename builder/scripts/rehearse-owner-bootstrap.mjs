// Local rehearsal ONLY (in-memory). Run: node scripts/rehearse-owner-bootstrap.mjs
import { memoryStore } from '../src/invitations.mjs';
import { bootstrapOwner } from '../src/owner-bootstrap.mjs';
const store = memoryStore();
store.listEntitlements = async () => [...store.ents.values()];
const secret = 'local-rehearsal-only-not-production';
console.log(await bootstrapOwner(store, { uid: 'brittany-local', bootstrapSecret: secret, expectedSecret: secret }));
try { await bootstrapOwner(store, { uid: 'second', bootstrapSecret: secret, expectedSecret: secret }); }
catch (e) { console.log('second bootstrap correctly denied:', e.code); }
