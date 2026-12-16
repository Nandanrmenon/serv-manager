import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  appsConfigure,
  appsPull,
  appsRemove,
  appsRollback,
  appsSnapshot,
  appsStart,
  appsStatus,
  parseDockerPs,
  parseEnv,
  renderEnv,
} from '../src/actions/apps.ts';
import { parseManifest } from '../src/catalog.ts';
import { BIN, CATALOG_DIR } from '../src/constants.ts';
import { FakeSys } from './fake-sys.ts';

const reject = (code: string) => (err: unknown) => (err as { code?: string }).code === code;
const REPO_CATALOG = path.resolve(import.meta.dirname, '../../catalog');

test('every app in the catalog passes the helper\'s checks', () => {
  const ids = fs.readdirSync(REPO_CATALOG).filter((d) => fs.statSync(path.join(REPO_CATALOG, d)).isDirectory());
  assert.ok(ids.length >= 5);
  for (const id of ids) {
    const manifest = parseManifest(id, JSON.parse(fs.readFileSync(path.join(REPO_CATALOG, id, 'app.json'), 'utf8')));
    if (manifest.type === 'docker-compose') {
      const compose = fs.readFileSync(path.join(REPO_CATALOG, id, 'compose.yml'), 'utf8');
      assert.ok(compose.includes('restart: unless-stopped'), `${id}: restart policy`);
      // Short-syntax binds create missing folders, which could fill the system disk.
      assert.ok(!/^\s*-\s*["']?\$\{[A-Z_]+\}[^\n]*:\//m.test(compose), `${id}: use "type: bind" mounts`);
      for (const s of manifest.settings) {
        assert.ok(compose.includes(`\${${s.key.toUpperCase()}}`), `${id}: ${s.key} is used`);
      }
    }
  }
});

test('manifests that could confuse the helper are refused', () => {
  const base = { id: 'x1', type: 'docker-compose', settings: [] };
  const bad = [
    { ...base, id: 'other' },
    { ...base, type: 'script' },
    { ...base, settings: [{ key: 'app_data', type: 'port' }] },
    { ...base, settings: [{ key: 'media', type: 'folder', access: 'view' }, { key: 'media_gid', type: 'port' }] },
    { ...base, settings: [{ key: 'm', type: 'folder', access: 'all' }] },
    { ...base, dataDirs: ['../etc'] },
    { ...base, type: 'apt', apt: { packages: ['ok', '-o=evil'] } },
    { ...base, type: 'apt', apt: { packages: ['ok'], services: ['ssh'] } },
  ];
  for (const m of bad) assert.throws(() => parseManifest('x1', m), reject('bad_catalog'), JSON.stringify(m));
});

test('.env values are quoted and secrets survive a reconfigure', () => {
  const env = renderEnv({ MEDIA: "/srv/storage/Kids' films (old)", PORT: '8096' });
  assert.deepEqual(parseEnv(env), { MEDIA: "/srv/storage/Kids' films (old)", PORT: '8096' });
  assert.throws(() => renderEnv({ X: 'a"b' }), reject('invalid_params'));
  assert.throws(() => renderEnv({ X: '${HOME}' }), reject('invalid_params'));
});

test('docker ps lines become one state per app', () => {
  const states = parseDockerPs('hb-immich\trunning\nhb-immich\texited\nhb-jellyfin\trunning\nother\trunning\n\thello\n');
  assert.deepEqual([...states], [['immich', 'partial'], ['jellyfin', 'running']]);
});

/** A server with storage mounted, Docker installed and the catalog in place. */
function server() {
  const sys = new FakeSys();
  const catalog = (id: string) => {
    for (const file of ['app.json', 'compose.yml']) {
      const src = path.join(REPO_CATALOG, id, file);
      if (fs.existsSync(src)) sys.files.set(`${CATALOG_DIR}/${id}/${file}`, fs.readFileSync(src, 'utf8'));
    }
  };
  ['jellyfin', 'immich', 'cockpit'].forEach(catalog);
  sys.files.set(BIN.docker, '');
  sys.dirs.add('/srv/storage/Media');
  sys.dirs.add('/srv/storage/Photos');
  sys.on(BIN.findmnt, () => ({ stdout: 'btrfs\n' }));
  sys.on(BIN.stat, (args) => ({ stdout: sys.dirs.has(args.at(-1)!) ? 'directory\n' : '', code: sys.dirs.has(args.at(-1)!) ? 0 : 1 }));
  sys.on(BIN.getent, (args) => {
    const ids: Record<string, string> = { 'hornbill-apps': '990', 'hbf3-view': '1003', 'hbf4-view': '1004' };
    const id = ids[args[1]!];
    return id ? { stdout: `${args[1]}:x:${id}:\n` } : { code: 2 };
  });
  sys.on(BIN.btrfs, (args) => {
    if (args[1] === 'create') sys.dirs.add(args[2]!);
    if (args[1] === 'delete') sys.dirs.delete(args[2]!);
    if (args[1] === 'snapshot') sys.dirs.add(args.at(-1)!);
    return { code: args[1] === 'show' && !sys.dirs.has(args[2]!) ? 1 : 0 };
  });
  return sys;
}

const jellyfin = { id: 'jellyfin', settings: { port: 8096, media: { id: 3, name: 'Media' } }, timezone: 'Europe/London' };

test('configuring a Docker app writes its compose project and data folder', async () => {
  const sys = server();
  await appsConfigure.run(appsConfigure.validate(jellyfin), sys);

  const env = parseEnv(sys.files.get('/var/lib/hornbillos-apps/jellyfin/.env')!);
  assert.deepEqual(env, {
    APP_DATA: '/srv/storage/.apps/jellyfin',
    APP_UID: '990',
    APP_GID: '990',
    TZ: 'Europe/London',
    PORT: '8096',
    MEDIA: '/srv/storage/Media',
    MEDIA_GID: '1003',
  });
  assert.equal(sys.files.get('/var/lib/hornbillos-apps/jellyfin/compose.yml'), sys.files.get(`${CATALOG_DIR}/jellyfin/compose.yml`));
  const cmds = sys.commands();
  assert.ok(cmds.includes('btrfs subvolume create /srv/storage/.apps/jellyfin'));
  assert.ok(sys.dirs.has('/srv/storage/.apps/jellyfin/config'));
  assert.ok(cmds.some((c) => c.startsWith('docker compose --project-name hb-jellyfin') && c.endsWith('config --quiet')));
});

test('settings are checked against the manifest, not trusted', async () => {
  const sys = server();
  const configure = (settings: object, id = 'jellyfin') =>
    appsConfigure.run(appsConfigure.validate({ id, settings, timezone: 'UTC' }), sys);

  await assert.rejects(configure({ port: 80, media: { id: 3, name: 'Media' } }), reject('invalid_params'));
  await assert.rejects(configure({ port: 8096 }), reject('invalid_params'));
  await assert.rejects(configure({ port: 8096, media: { id: 3, name: 'Media' }, extra: 1 }), reject('invalid_params'));
  await assert.rejects(configure({ port: 8096, media: { id: 3, name: 'Missing' } }), reject('not_found'));
  assert.throws(() => appsConfigure.validate({ id: 'jellyfin', settings: { media: { id: 3, name: '../etc' } }, timezone: 'UTC' }), reject('invalid_params'));
  assert.throws(() => appsConfigure.validate({ id: '../x', settings: {}, timezone: 'UTC' }), reject('invalid_params'));
  await assert.rejects(configure({}, 'nonexistent'), reject('not_found'));
  // Secrets are made by the server, never chosen by the caller.
  await assert.rejects(configure({ port: 2283, photos: { id: 4, name: 'Photos' }, db_password: 1 }, 'immich'), reject('invalid_params'));
});

test('a generated secret is kept when the app is reconfigured', async () => {
  const sys = server();
  const immich = { id: 'immich', settings: { port: 2283, photos: { id: 4, name: 'Photos' } }, timezone: 'UTC' };
  await appsConfigure.run(appsConfigure.validate(immich), sys);
  const first = parseEnv(sys.files.get('/var/lib/hornbillos-apps/immich/.env')!).DB_PASSWORD;
  assert.match(first!, /^[0-9a-f]{48}$/);
  await appsConfigure.run(appsConfigure.validate({ ...immich, settings: { ...immich.settings, port: 2284 } }), sys);
  const env = parseEnv(sys.files.get('/var/lib/hornbillos-apps/immich/.env')!);
  assert.equal(env.DB_PASSWORD, first);
  assert.equal(env.PORT, '2284');
});

test('Docker apps never start without the storage drives', async () => {
  const sys = server();
  await appsConfigure.run(appsConfigure.validate(jellyfin), sys);
  sys.on(BIN.findmnt, () => ({ stdout: '', code: 1 }));
  await assert.rejects(appsStart.run({ id: 'jellyfin' }, sys), reject('no_storage'));
});

test('removing an app keeps its data unless asked, and deletes only its own subvolume', async () => {
  const sys = server();
  await appsConfigure.run(appsConfigure.validate(jellyfin), sys);
  await appsRemove.run(appsRemove.validate({ id: 'jellyfin' }), sys);
  assert.ok(!sys.commands().some((c) => c.includes('subvolume delete')));
  assert.ok(!sys.files.has('/var/lib/hornbillos-apps/jellyfin/.env'));
  assert.ok(sys.commands().some((c) => c.includes('hb-jellyfin') && c.includes('down --remove-orphans')));

  await appsConfigure.run(appsConfigure.validate(jellyfin), sys);
  await appsRemove.run(appsRemove.validate({ id: 'jellyfin', deleteData: true }), sys);
  assert.ok(sys.commands().includes('btrfs subvolume delete /srv/storage/.apps/jellyfin'));

  // Something that is not a subvolume (e.g. planted there) is left alone.
  const other = server();
  other.dirs.add('/srv/storage/.apps/jellyfin');
  other.on(BIN.btrfs, () => ({ code: 1 }));
  await assert.rejects(appsRemove.run({ id: 'jellyfin', deleteData: true }, other), reject('invalid_state'));
  assert.ok(!other.commands().some((c) => c.includes('subvolume delete')));
});

test('apt apps only remove the packages they installed', async () => {
  const sys = server();
  let installed = false;
  sys.on(BIN.dpkgQuery, () => (installed ? { stdout: 'install ok installed' } : { code: 1 }));
  sys.on(BIN.aptGet, (args) => {
    if (args.includes('install')) installed = true;
    return {};
  });
  await appsPull.run({ id: 'cockpit' }, sys);
  assert.ok(sys.commands().some((c) => c.endsWith('install -y --no-install-recommends cockpit')));
  assert.equal(sys.files.get('/var/lib/hornbillos-apps/cockpit/installed-packages'), 'cockpit\n');
  await appsStart.run({ id: 'cockpit' }, sys);
  assert.ok(sys.commands().includes('systemctl enable --now cockpit.socket'));
  await appsRemove.run({ id: 'cockpit', deleteData: false }, sys);
  assert.ok(sys.commands().some((c) => c.endsWith('remove -y cockpit')));

  // Already installed before HornbillOS: installing records nothing, removing leaves it.
  const pre = server();
  pre.on(BIN.dpkgQuery, () => ({ stdout: 'install ok installed' }));
  await appsPull.run({ id: 'cockpit' }, pre);
  await appsRemove.run({ id: 'cockpit', deleteData: false }, pre);
  assert.ok(!pre.commands().some((c) => c.startsWith('apt-get')));
});

test('installing without internet says so plainly', async () => {
  const sys = server();
  sys.on(BIN.dpkgQuery, () => ({ code: 1 }));
  sys.on(BIN.aptGet, (args) =>
    args.includes('install')
      ? { code: 100, stderr: "E: Failed to fetch http://archive.ubuntu.com/ubuntu/pool/main/c/cockpit.deb  Temporary failure resolving 'archive.ubuntu.com'\n" }
      : {},
  );
  await assert.rejects(appsPull.run({ id: 'cockpit' }, sys), reject('offline'));

  // Other failures keep their own message.
  const broken = server();
  broken.on(BIN.dpkgQuery, () => ({ code: 1 }));
  broken.on(BIN.aptGet, (args) => (args.includes('install') ? { code: 100, stderr: 'E: Unable to locate package cockpit\n' } : {}));
  await assert.rejects(appsPull.run({ id: 'cockpit' }, broken), reject('command_failed'));
});

test('status reports each app from one docker ps', async () => {
  const sys = server();
  sys.on(BIN.docker, (args) => (args[0] === 'ps' ? { stdout: 'hb-jellyfin\trunning\nhb-immich\texited\n' } : {}));
  sys.on(BIN.dpkgQuery, () => ({ code: 1 }));
  const result = (await appsStatus.run(appsStatus.validate({ ids: ['jellyfin', 'immich', 'cockpit', 'gone'] }), sys)) as {
    docker: boolean;
    apps: Record<string, unknown>;
  };
  assert.equal(result.docker, true);
  const states = Object.fromEntries(Object.entries(result.apps).map(([id, a]: [string, any]) => [id, a.state]));
  assert.deepEqual(states, { jellyfin: 'running', immich: 'stopped', cockpit: 'missing', gone: 'missing' });
});

test('reconfiguring keeps the installed version; only an update takes the catalog\'s', async () => {
  const sys = server();
  const dir = '/var/lib/hornbillos-apps/jellyfin';
  await appsConfigure.run(appsConfigure.validate(jellyfin), sys);
  assert.equal(sys.files.get(`${dir}/version`), '12.4\n');

  // A newer HornbillOS ships a newer Jellyfin in its catalog.
  sys.files.set(`${CATALOG_DIR}/jellyfin/app.json`, sys.files.get(`${CATALOG_DIR}/jellyfin/app.json`)!.replace('"12.4"', '"13.0"'));
  sys.files.set(`${CATALOG_DIR}/jellyfin/compose.yml`, '# jellyfin 13\n');

  await appsConfigure.run(appsConfigure.validate({ ...jellyfin, settings: { ...jellyfin.settings, port: 8097 } }), sys);
  assert.equal(sys.files.get(`${dir}/version`), '12.4\n', 'settings change does not update');
  assert.notEqual(sys.files.get(`${dir}/compose.yml`), '# jellyfin 13\n');
  assert.equal(parseEnv(sys.files.get(`${dir}/.env`)!).PORT, '8097');

  const result = await appsConfigure.run(appsConfigure.validate({ ...jellyfin, update: true }), sys);
  assert.deepEqual(result, { version: '13.0' });
  assert.equal(sys.files.get(`${dir}/compose.yml`), '# jellyfin 13\n');
});

test('an update can be undone: data and version come back from the snapshot', async () => {
  const sys = server();
  const dir = '/var/lib/hornbillos-apps/jellyfin';
  await appsConfigure.run(appsConfigure.validate(jellyfin), sys);
  const oldCompose = sys.files.get(`${dir}/compose.yml`);

  await appsSnapshot.run({ id: 'jellyfin' }, sys);
  assert.ok(sys.commands().includes('btrfs subvolume snapshot -r /srv/storage/.apps/jellyfin /srv/storage/.apps/.before-update/jellyfin'));
  const stopAt = sys.commands().findIndex((c) => c.includes('hb-jellyfin') && c.endsWith(' stop'));
  const snapAt = sys.commands().findIndex((c) => c.includes('subvolume snapshot -r'));
  assert.ok(stopAt >= 0 && stopAt < snapAt, 'the app is stopped before its data is copied');

  sys.files.set(`${CATALOG_DIR}/jellyfin/app.json`, sys.files.get(`${CATALOG_DIR}/jellyfin/app.json`)!.replace('"12.4"', '"13.0"'));
  sys.files.set(`${CATALOG_DIR}/jellyfin/compose.yml`, '# jellyfin 13\n');
  await appsConfigure.run(appsConfigure.validate({ ...jellyfin, update: true }), sys);

  const status = (await appsStatus.run({ ids: ['jellyfin'] }, sys)) as { apps: Record<string, { version: string; canUndo: boolean }> };
  assert.deepEqual([status.apps.jellyfin!.version, status.apps.jellyfin!.canUndo], ['13.0', true]);

  const back = await appsRollback.run({ id: 'jellyfin' }, sys);
  assert.deepEqual(back, { version: '12.4' });
  assert.equal(sys.files.get(`${dir}/compose.yml`), oldCompose);
  const cmds = sys.commands();
  assert.ok(cmds.includes('btrfs subvolume delete /srv/storage/.apps/jellyfin'));
  assert.ok(cmds.includes('btrfs subvolume snapshot /srv/storage/.apps/.before-update/jellyfin /srv/storage/.apps/jellyfin'));
  assert.ok(cmds.at(-1)!.endsWith('up --detach --remove-orphans'));
  await assert.rejects(appsRollback.run({ id: 'jellyfin' }, sys), reject('not_found'), 'only once');
});
