#!/usr/bin/env node
// Sets the HornbillOS version everywhere it is kept:
//   node scripts/set-version.mjs 0.2.0
// Then commit, and tag the release: git tag v0.2.0 && git push origin v0.2.0
import fs from 'node:fs';
import path from 'node:path';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version ?? '')) {
  console.error('Usage: node scripts/set-version.mjs 1.2.3');
  process.exit(1);
}
const root = path.join(import.meta.dirname, '..');
for (const file of ['package.json', 'backend/package.json', 'helper/package.json']) {
  const full = path.join(root, file);
  const pkg = JSON.parse(fs.readFileSync(full, 'utf8'));
  pkg.version = version;
  fs.writeFileSync(full, `${JSON.stringify(pkg, null, 2)}\n`);
  console.log(`${file}: ${version}`);
}
// package-lock.json records the workspace versions too.
const lockFile = path.join(root, 'package-lock.json');
const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
lock.version = version;
for (const key of ['', 'backend', 'helper']) if (lock.packages?.[key]) lock.packages[key].version = version;
fs.writeFileSync(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
console.log('package-lock.json: updated');
