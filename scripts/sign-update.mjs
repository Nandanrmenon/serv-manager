#!/usr/bin/env node
// Describes and signs a HornbillOS update for a release:
//
//   HORNBILL_UPDATE_KEY="$(cat key.pem)" node scripts/sign-update.mjs dist/hornbillos-0.2.0.tar.gz 0.2.0 notes.txt
//
// Writes hornbillos-update.json and hornbillos-update.json.sig next to the
// bundle. Servers download both from the latest release, check the signature
// with packaging/update-key.pub, and then the bundle's checksum.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [bundle, version, notesFile] = process.argv.slice(2);
if (!bundle || !version) {
  console.error('Usage: node scripts/sign-update.mjs BUNDLE.tar.gz VERSION [NOTES.txt]');
  process.exit(1);
}
const pem = process.env.HORNBILL_UPDATE_KEY;
if (!pem) {
  console.error('HORNBILL_UPDATE_KEY is not set (the private key, see scripts/make-update-key.mjs).');
  process.exit(1);
}
const name = `hornbillos-${version}.tar.gz`;
if (path.basename(bundle) !== name) {
  console.error(`The bundle must be named ${name}.`);
  process.exit(1);
}
const key = crypto.createPrivateKey(pem);
const data = fs.readFileSync(bundle);
const manifest = Buffer.from(
  `${JSON.stringify(
    {
      version,
      bundle: name,
      sha256: crypto.createHash('sha256').update(data).digest('hex'),
      size: data.length,
      notes: notesFile ? fs.readFileSync(notesFile, 'utf8').trim() : '',
      published: new Date().toISOString(),
    },
    null,
    2,
  )}\n`,
);
const dir = path.dirname(bundle);
fs.writeFileSync(path.join(dir, 'hornbillos-update.json'), manifest);
fs.writeFileSync(path.join(dir, 'hornbillos-update.json.sig'), `${crypto.sign(null, manifest, key).toString('base64')}\n`);

// Check with the public key the servers have, so a wrong secret fails here, not on every server.
const pubFile = path.join(import.meta.dirname, '..', 'packaging', 'update-key.pub');
if (fs.existsSync(pubFile)) {
  const sig = Buffer.from(fs.readFileSync(path.join(dir, 'hornbillos-update.json.sig'), 'utf8').trim(), 'base64');
  if (!crypto.verify(null, manifest, crypto.createPublicKey(fs.readFileSync(pubFile)), sig)) {
    console.error('The signature does not match packaging/update-key.pub: HORNBILL_UPDATE_KEY is not the release key.');
    process.exit(1);
  }
}
console.log(`Signed ${name} (${data.length} bytes)`);
