#!/usr/bin/env node
// Makes the key pair that signs HornbillOS updates. Run once:
//
//   node scripts/make-update-key.mjs ~/hornbillos-update-key.pem
//
// Writes the private key to the file you name (readable only by you; it is
// never printed) and the public key to packaging/update-key.pub, which goes
// into every install. Then:
//   1. Add the private key as the GitHub secret HORNBILL_UPDATE_KEY
//      (gh secret set HORNBILL_UPDATE_KEY < ~/hornbillos-update-key.pem).
//   2. Keep a backup of it somewhere safe. Without it, servers cannot be updated;
//      anyone who has it can make updates that servers will install.
//   3. Commit packaging/update-key.pub.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2];
if (!out) {
  console.error('Usage: node scripts/make-update-key.mjs PRIVATE-KEY-FILE');
  process.exit(1);
}
const pub = path.join(import.meta.dirname, '..', 'packaging', 'update-key.pub');
if (fs.existsSync(out)) {
  console.error(`${out} already exists. Refusing to overwrite a key.`);
  process.exit(1);
}
if (fs.existsSync(pub)) {
  console.error(`${pub} already exists. Servers trust that key; replacing it means they can no longer be updated.`);
  console.error('Delete it yourself first if you really mean to start over.');
  process.exit(1);
}
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync(out, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
fs.writeFileSync(pub, publicKey.export({ type: 'spki', format: 'pem' }));
console.log(`Private key: ${out} (keep it secret, and back it up)`);
console.log(`Public key:  ${pub} (commit this)`);
