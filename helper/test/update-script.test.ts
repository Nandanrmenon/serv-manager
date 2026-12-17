// Runs packaging/bin/hornbillos-update (the root job that installs an update)
// against a pretend install in a temporary folder, with stand-ins for
// systemctl and curl. The pretend installer copies files the way install.sh
// does, and writes to the database the way a new version's migration would.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

const SCRIPT = path.resolve(import.meta.dirname, '../../packaging/bin/hornbillos-update');
const roots: string[] = [];
afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true });
});

const write = (file: string, data: string, mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data, { mode });
};

const INSTALLER = `#!/usr/bin/env bash
set -euo pipefail
R="$HORNBILL_TEST_ROOT"
HERE="$(cd "$(dirname "$0")" && pwd)"
for part in backend helper bin; do rm -rf "$R/usr/lib/hornbillos/$part"; cp -a "$HERE/$part" "$R/usr/lib/hornbillos/$part"; done
rm -rf "$R/usr/share/hornbillos/ui"; cp -a "$HERE/ui" "$R/usr/share/hornbillos/ui"
cp "$HERE/install.sh" "$R/usr/lib/hornbillos/install.sh"
# Only a newer version changes the database (a migration); 0.1.0 never does.
v="$(node -p "require('$HERE/helper/package.json').version")"
[[ "$v" == 0.1.0 ]] || echo "data written by $v" > "$R/var/lib/hornbillos/hornbillos.db"
systemctl restart hornbillos.service
`;

/** A HornbillOS version laid out as a bundle (or as the installed files). */
function version(dir: string, v: string, { reports = v, withInstaller = true } = {}) {
  write(`${dir}/backend/package.json`, JSON.stringify({ version: reports }));
  write(`${dir}/backend/dist/main.js`, `// ${v}`);
  write(`${dir}/helper/package.json`, JSON.stringify({ version: v }));
  write(`${dir}/bin/hornbillos-update`, fs.readFileSync(SCRIPT, 'utf8'), 0o755);
  write(`${dir}/ui/index.html`, `ui ${v}`);
  write(`${dir}/catalog/README`, 'apps');
  if (withInstaller) write(`${dir}/install.sh`, INSTALLER, 0o755);
}

function machine(bundle: { reports?: string }) {
  const R = fs.mkdtempSync(path.join(os.tmpdir(), 'hornbill-update-'));
  roots.push(R);
  // Installed: 0.1.0, from before updates existed (so it kept no installer).
  version(`${R}/usr/lib/hornbillos`, '0.1.0', { withInstaller: false });
  fs.renameSync(`${R}/usr/lib/hornbillos/ui`, `${R}/tmp-ui`);
  fs.renameSync(`${R}/usr/lib/hornbillos/catalog`, `${R}/tmp-catalog`);
  fs.mkdirSync(`${R}/usr/share/hornbillos`, { recursive: true });
  fs.renameSync(`${R}/tmp-ui`, `${R}/usr/share/hornbillos/ui`);
  fs.renameSync(`${R}/tmp-catalog`, `${R}/usr/share/hornbillos/catalog`);
  write(`${R}/etc/systemd/system/hornbillos.service`, '[Unit]');
  write(`${R}/etc/systemd/system/hornbillos-scrub.timer`, '[Timer]');
  write(`${R}/etc/hornbillos/hornbillos.env`, 'HORNBILL_PORT=80\n');
  write(`${R}/var/lib/hornbillos/hornbillos.db`, "the owner's data");
  fs.mkdirSync(`${R}/var/lib/hornbillos-update`, { recursive: true });

  // The update: 0.2.0. A broken one never answers as 0.2.0.
  version(`${R}/build/hornbillos`, '0.2.0', bundle);
  execFileSync('tar', ['-czf', `${R}/var/lib/hornbillos-update/hornbillos-0.2.0.tar.gz`, '-C', `${R}/build`, 'hornbillos']);

  // Stand-ins: systemctl only notes what it was asked; the API "answers" with
  // whichever backend version is installed; sleeping is skipped.
  write(`${R}/stubs/systemctl`, `#!/bin/sh\necho "systemctl $*" >> "$HORNBILL_TEST_ROOT/calls.log"\n`, 0o755);
  write(
    `${R}/stubs/curl`,
    `#!/bin/sh\nprintf '{"ok":true,"version":"%s"}' "$(node -p "require('$HORNBILL_TEST_ROOT/usr/lib/hornbillos/backend/package.json').version")"\n`,
    0o755,
  );
  write(`${R}/stubs/sleep`, '#!/bin/sh\nexit 0\n', 0o755);

  const run = () =>
    spawnSync('bash', [SCRIPT, `${R}/var/lib/hornbillos-update/hornbillos-0.2.0.tar.gz`, '0.2.0'], {
      env: { HORNBILL_TEST_ROOT: R, PATH: `${R}/stubs:${process.env.PATH}` },
      encoding: 'utf8',
    });
  const read = (file: string) => fs.readFileSync(`${R}${file}`, 'utf8');
  const status = () => JSON.parse(read('/var/lib/hornbillos-update/status.json'));
  return { R, run, read, status };
}

test('an update installs, keeps the previous version, and reports done', () => {
  const m = machine({});
  const res = m.run();
  assert.equal(res.status, 0, `${res.stdout}\n---\n${res.stderr}`);
  assert.equal(m.status().state, 'done');
  assert.equal(m.status().from, '0.1.0');
  assert.equal(m.status().to, '0.2.0');
  assert.equal(JSON.parse(m.read('/usr/lib/hornbillos/backend/package.json')).version, '0.2.0');
  assert.equal(m.read('/usr/share/hornbillos/ui/index.html'), 'ui 0.2.0');
  // The previous version and the database from before are kept.
  assert.equal(JSON.parse(m.read('/var/lib/hornbillos-update/previous/backend/package.json')).version, '0.1.0');
  assert.equal(m.read('/var/lib/hornbillos-update/previous/db/hornbillos.db'), "the owner's data");
  assert.ok(fs.existsSync(`${m.R}/var/lib/hornbillos-update/previous/install.sh`), 'an installer to go back with');
  assert.equal(fs.existsSync(`${m.R}/var/lib/hornbillos-update/hornbillos-0.2.0.tar.gz`), false, 'bundle cleaned up');
  assert.match(m.read('/calls.log'), /systemctl stop hornbillos\.service/, 'the API was stopped for the database copy');
});

test('an update that does not start is rolled back, database included', () => {
  const m = machine({ reports: '0.0.0-broken' });
  const res = m.run();
  assert.equal(res.status, 1);
  const status = m.status();
  assert.equal(status.state, 'failed');
  assert.match(status.message, /did not start, so HornbillOS 0\.1\.0 was put back/);
  assert.equal(JSON.parse(m.read('/usr/lib/hornbillos/backend/package.json')).version, '0.1.0');
  assert.equal(m.read('/usr/share/hornbillos/ui/index.html'), 'ui 0.1.0');
  // The new version had changed the database; the old one gets its own back.
  assert.equal(m.read('/var/lib/hornbillos/hornbillos.db'), "the owner's data");
});

test('a bundle that cannot be unpacked changes nothing', () => {
  const m = machine({});
  fs.writeFileSync(`${m.R}/var/lib/hornbillos-update/hornbillos-0.2.0.tar.gz`, 'not a tarball');
  const res = m.run();
  assert.equal(res.status, 1);
  assert.equal(m.status().state, 'failed');
  assert.match(m.status().message, /could not be unpacked/);
  assert.equal(JSON.parse(m.read('/usr/lib/hornbillos/backend/package.json')).version, '0.1.0');
  assert.equal(fs.existsSync(`${m.R}/calls.log`), false, 'nothing was stopped');
});
