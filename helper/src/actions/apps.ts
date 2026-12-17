import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { APP_ID, catalogPath, envName, loadManifest, type Manifest } from '../catalog.ts';
import { APPS_DATA_ROOT, APPS_DIR, APPS_USER, BIN, folderGroup, STORAGE_ROOT } from '../constants.ts';
import { poolMounted, requirePool } from '../disks.ts';
import { ActionError, type Sys } from '../sys.ts';
import { bool, FOLDER_NAME, obj, onlyKeys, type Params, str, strList } from '../validate.ts';
import { TIMEZONE } from './system.ts';
import { action } from './types.ts';

/**
 * App Store actions. An app is chosen by id and always described by the
 * root-owned catalog; the API only supplies setting values, which are checked
 * against the manifest here.
 *
 * Docker apps:  configure -> pull -> start, as compose project "hb-<id>".
 * apt apps:     pull installs the packages, start enables the services.
 *
 * Updates never happen by themselves. An installed app keeps its own copy of
 * the compose file (with exact, digest-pinned images), so restarting it or
 * changing its settings runs the same version. Only configure with
 * update: true takes the catalog's newer version, and the API snapshots the
 * app's data first (apps.snapshot) so a bad update can be undone (apps.rollback).
 */

const MINUTE = 60_000;
const APT_ENV = { DEBIAN_FRONTEND: 'noninteractive' };
const APT_OPTIONS = ['-o', 'DPkg::Lock::Timeout=300', '-o', 'Dpkg::Options::=--force-confold'];
const DOCKER_PACKAGES = ['docker.io', 'docker-compose-v2'];

/**
 * Docker starts only once the storage pool is mounted, so apps never run
 * against an empty /srv/storage (on the system drive). If the pool cannot be
 * mounted at boot (a drive missing), the helper starts Docker after opening it.
 */
export const DOCKER_DROPIN = '/etc/systemd/system/docker.service.d/hornbillos.conf';
const DOCKER_DROPIN_TEXT = `# Written by HornbillOS: start apps only after the storage drives are mounted.
[Unit]
Requires=srv-storage.mount
After=srv-storage.mount
`;

/** Lowest port an app may publish (below this are system services). */
const MIN_PORT = 1024;

const appDir = (id: string) => path.posix.join(APPS_DIR, id);
const dataDir = (id: string) => path.posix.join(APPS_DATA_ROOT, id);
/** The read-only copy of an app's data taken before its last update. */
const SNAPSHOTS = path.posix.join(APPS_DATA_ROOT, '.before-update');
const snapshotDir = (id: string) => path.posix.join(SNAPSHOTS, id);
/** Files that make up an installed version; each kept as <name>.previous across an update. */
const VERSION_FILES = ['compose.yml', '.env', 'version'] as const;
/** apt packages this app installed itself (so removing it never removes something that was already there). */
const installedList = (id: string) => path.posix.join(appDir(id), 'installed-packages');

function idParam(params: Params): string {
  return str(params, 'id', APP_ID, 'app id');
}

function compose(id: string, ...args: string[]): string[] {
  const dir = appDir(id);
  return [
    'compose',
    '--project-name', `hb-${id}`,
    '--project-directory', dir,
    '--file', `${dir}/compose.yml`,
    '--env-file', `${dir}/.env`,
    ...args,
  ];
}

// ---- small system helpers ---------------------------------------------------

async function packageInstalled(sys: Sys, pkg: string): Promise<boolean> {
  const r = await sys.run(BIN.dpkgQuery, ['-W', '-f=${Status}', pkg], { allowFail: true });
  return r.code === 0 && r.stdout.includes('install ok installed');
}

/** What apt and Docker print when the server cannot reach the internet. */
const OFFLINE = /Temporary failure resolving|Could not resolve|Network is unreachable|Could not connect to|no such host|dial tcp|i\/o timeout|TLS handshake timeout/i;

/** Runs a download; a failure for lack of internet becomes a message people can act on. */
async function download<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof Error && OFFLINE.test(err.message)) {
      throw new ActionError('offline', 'Installing needs the internet. Check that the server is connected, then try again.');
    }
    throw err;
  }
}

/**
 * recommends: false for catalog apps, so they bring only what they need. (Cockpit
 * would otherwise add NetworkManager, which can take over the server's network,
 * and smartmontools a mail server.)
 */
async function aptInstall(sys: Sys, packages: string[], { recommends }: { recommends: boolean }): Promise<void> {
  await sys.run(BIN.aptGet, [...APT_OPTIONS, 'update'], { env: APT_ENV, timeoutMs: 10 * MINUTE, allowFail: true });
  const extra = recommends ? [] : ['--no-install-recommends'];
  await download(
    sys.run(BIN.aptGet, [...APT_OPTIONS, 'install', '-y', ...extra, ...packages], { env: APT_ENV, timeoutMs: 30 * MINUTE }),
  );
}

async function lookupId(sys: Sys, db: 'passwd' | 'group', name: string): Promise<number> {
  const r = await sys.run(BIN.getent, [db, name], { allowFail: true });
  const id = Number(r.stdout.split(':')[2]);
  if (r.code !== 0 || !Number.isInteger(id)) throw new ActionError('not_found', `${db === 'passwd' ? 'User' : 'Group'} ${name} does not exist`);
  return id;
}

async function ensureAppsUser(sys: Sys): Promise<void> {
  const r = await sys.run(BIN.getent, ['passwd', APPS_USER], { allowFail: true });
  if (r.code === 0) return;
  await sys.run(BIN.useradd, [
    '--system', '--no-create-home', '--home-dir', '/nonexistent', '--shell', '/usr/sbin/nologin',
    '--user-group', '--comment', 'HornbillOS apps', APPS_USER,
  ]);
}

/** A real directory, not a symlink planted to point elsewhere. */
async function isRealDir(sys: Sys, dir: string): Promise<boolean> {
  const r = await sys.run(BIN.stat, ['--format=%F', dir], { allowFail: true });
  return r.code === 0 && r.stdout.trim() === 'directory';
}

async function isSubvolume(sys: Sys, dir: string): Promise<boolean> {
  return (await sys.run(BIN.btrfs, ['subvolume', 'show', dir], { allowFail: true })).code === 0;
}

async function dockerReady(sys: Sys): Promise<boolean> {
  if (!(await sys.exists(BIN.docker))) return false;
  return (await sys.run(BIN.docker, ['compose', 'version'], { allowFail: true })).code === 0;
}

async function requireConfigured(sys: Sys, id: string): Promise<void> {
  if (!(await sys.exists(`${appDir(id)}/compose.yml`))) throw new ActionError('not_installed', `${id} is not installed`);
}

// ---- .env -------------------------------------------------------------------

/** KEY="value" lines. Values never contain quotes, backslashes, $ or newlines (checked below). */
export function renderEnv(vars: Record<string, string>): string {
  const lines = Object.entries(vars).map(([k, v]) => {
    if (/["\\$\n\r]/.test(v)) throw new ActionError('invalid_params', `Unsupported character in ${k}`);
    return `${k}="${v}"`;
  });
  return `# Written by HornbillOS. Change the app's settings in the web interface instead.\n${lines.join('\n')}\n`;
}

export function parseEnv(text: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^([A-Z][A-Z0-9_]*)="([^"]*)"$/.exec(line.trim());
    if (m) vars[m[1]!] = m[2]!;
  }
  return vars;
}

// ---- parameters ---------------------------------------------------------------

export type SettingValue = number | { id: number; name: string };

function settingsParam(params: Params): Record<string, SettingValue> {
  const raw = obj(params, 'settings');
  const out: Record<string, SettingValue> = {};
  const keys = Object.keys(raw);
  if (keys.length > 16) throw new ActionError('invalid_params', 'Too many settings');
  for (const key of keys) {
    if (!/^[a-z][a-z0-9_]{0,30}$/.test(key)) throw new ActionError('invalid_params', 'Invalid setting name');
    const value = raw[key];
    if (typeof value === 'number' && Number.isInteger(value)) {
      out[key] = value;
    } else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const folder = value as Params;
      onlyKeys(folder, ['id', 'name']);
      const id = folder.id;
      if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > 9_999_999) {
        throw new ActionError('invalid_params', 'Invalid folder id');
      }
      out[key] = { id, name: str(folder, 'name', FOLDER_NAME, 'folder name') };
    } else {
      throw new ActionError('invalid_params', `Invalid value for ${key}`);
    }
  }
  return out;
}

/**
 * The compose variables for an app: built-ins, then one per setting. Secrets
 * are kept from the previous .env, or made up the first time.
 */
export async function appEnv(
  sys: Sys,
  manifest: Manifest,
  settings: Record<string, SettingValue>,
  timezone: string,
  previous: Record<string, string>,
): Promise<Record<string, string>> {
  const known = new Set(manifest.settings.map((s) => s.key));
  for (const key of Object.keys(settings)) {
    if (!known.has(key)) throw new ActionError('invalid_params', `Unknown setting "${key}"`);
  }
  const vars: Record<string, string> = {
    APP_DATA: dataDir(manifest.id),
    APP_UID: String(await lookupId(sys, 'passwd', APPS_USER)),
    APP_GID: String(await lookupId(sys, 'group', APPS_USER)),
    TZ: timezone,
  };
  for (const spec of manifest.settings) {
    const name = envName(spec.key);
    const value = settings[spec.key];
    if (spec.type === 'secret') {
      if (value !== undefined) throw new ActionError('invalid_params', `"${spec.key}" is set by the server`);
      vars[name] = previous[name] && /^[0-9a-f]{32,}$/.test(previous[name]) ? previous[name] : randomBytes(24).toString('hex');
    } else if (spec.type === 'port') {
      if (typeof value !== 'number' || value < MIN_PORT || value > 65535) {
        throw new ActionError('invalid_params', `"${spec.key}" must be a port from ${MIN_PORT} to 65535`);
      }
      vars[name] = String(value);
    } else {
      if (typeof value !== 'object') throw new ActionError('invalid_params', `"${spec.key}" must be a folder`);
      const folder = path.posix.join(STORAGE_ROOT, value.name);
      if (path.posix.dirname(folder) !== STORAGE_ROOT || !(await isRealDir(sys, folder))) {
        throw new ActionError('not_found', `The folder "${value.name}" does not exist`);
      }
      vars[name] = folder;
      vars[`${name}_GID`] = String(await lookupId(sys, 'group', folderGroup(value.id, spec.access)));
    }
  }
  return vars;
}

// ---- actions ------------------------------------------------------------------

/** Installs Docker (first Docker app only) and the account apps run as. */
export const appsPrepare = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['id']);
    return { id: idParam(params) };
  },
  async run({ id }, sys) {
    const manifest = await loadManifest(sys, id);
    if (manifest.type !== 'docker-compose') return { installedDocker: false };
    await requirePool(sys);

    let installedDocker = false;
    if (!(await dockerReady(sys))) {
      await aptInstall(sys, DOCKER_PACKAGES, { recommends: true });
      installedDocker = true;
    }
    // Rewritten when HornbillOS changes it (older versions only ordered Docker after the mount).
    const current = (await sys.exists(DOCKER_DROPIN)) ? await sys.readFile(DOCKER_DROPIN) : null;
    if (current !== DOCKER_DROPIN_TEXT) {
      await sys.mkdir(path.posix.dirname(DOCKER_DROPIN), 0o755);
      await sys.writeFile(DOCKER_DROPIN, DOCKER_DROPIN_TEXT, 0o644);
      await sys.run(BIN.systemctl, ['daemon-reload']);
    }
    await sys.run(BIN.systemctl, ['enable', '--now', 'docker.service']);
    await ensureAppsUser(sys);
    return { installedDocker };
  },
});

/** Writes the app's compose file and settings, and creates its data folder on the storage pool. */
export const appsConfigure = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['id', 'settings', 'timezone', 'update']);
    return {
      id: idParam(params),
      settings: settingsParam(params),
      timezone: str(params, 'timezone', TIMEZONE, 'time zone'),
      /** Take the catalog's version of the app instead of keeping the installed one. */
      update: bool(params, 'update', false),
    };
  },
  async run({ id, settings, timezone, update }, sys) {
    const manifest = await loadManifest(sys, id);
    if (manifest.type === 'apt') {
      await sys.mkdir(APPS_DIR, 0o700);
      await sys.mkdir(appDir(id), 0o700);
      return { ok: true };
    }
    await requirePool(sys);

    const dir = appDir(id);
    const envFile = `${dir}/.env`;
    const previous = (await sys.exists(envFile)) ? parseEnv(await sys.readFile(envFile)) : {};
    const vars = await appEnv(sys, manifest, settings, timezone, previous);

    // The app's own data: a subvolume on the pool, so it is mirrored and easy to delete.
    if (!(await sys.exists(APPS_DATA_ROOT))) await sys.mkdir(APPS_DATA_ROOT, 0o711);
    const data = dataDir(id);
    if (!(await sys.exists(data))) {
      await sys.run(BIN.btrfs, ['subvolume', 'create', data]);
      await sys.run(BIN.chown, [`${APPS_USER}:${APPS_USER}`, data]);
      await sys.run(BIN.chmod, ['0750', data]);
    } else if (!(await isRealDir(sys, data))) {
      throw new ActionError('invalid_state', `${data} is not a folder`);
    }
    for (const sub of manifest.dataDirs) {
      const full = path.posix.join(data, sub);
      if (await sys.exists(full)) continue;
      await sys.mkdir(full, 0o750);
      // Only on creation: some images (databases) take over their folder afterwards.
      await sys.run(BIN.chown, [`${APPS_USER}:${APPS_USER}`, full]);
    }

    await sys.mkdir(APPS_DIR, 0o700);
    await sys.mkdir(dir, 0o700);
    const installed = await sys.exists(`${dir}/compose.yml`);
    if (!installed || update) {
      await sys.writeFile(`${dir}/compose.yml`, await sys.readFile(catalogPath(id, 'compose.yml')), 0o600);
      await sys.writeFile(`${dir}/version`, `${manifest.version}\n`, 0o600);
    }
    await sys.writeFile(envFile, renderEnv(vars), 0o600);

    const check = await sys.run(BIN.docker, compose(id, 'config', '--quiet'), { allowFail: true });
    if (check.code !== 0) {
      throw new ActionError('bad_catalog', `The app's compose file was not accepted: ${check.stderr.trim().split('\n').pop()}`);
    }
    return { version: await installedVersion(sys, id) };
  },
});

async function installedVersion(sys: Sys, id: string): Promise<string | null> {
  const file = `${appDir(id)}/version`;
  return (await sys.exists(file)) ? (await sys.readFile(file)).trim() || null : null;
}

/** An app's own data subvolume, checked to be exactly that before anything replaces or deletes it. */
async function requireDataSubvolume(sys: Sys, dir: string): Promise<void> {
  if (!(await isRealDir(sys, dir)) || !(await isSubvolume(sys, dir))) {
    throw new ActionError('invalid_state', `${dir} is not an app data folder; it was left alone`);
  }
}

async function deleteSnapshot(sys: Sys, id: string): Promise<void> {
  const snap = snapshotDir(id);
  if (!(await sys.exists(snap))) return;
  await requireDataSubvolume(sys, snap);
  await sys.run(BIN.btrfs, ['subvolume', 'delete', snap], { timeoutMs: 10 * MINUTE });
}

async function forgetPrevious(sys: Sys, id: string): Promise<void> {
  for (const name of VERSION_FILES) await sys.removeFile(`${appDir(id)}/${name}.previous`);
}

/**
 * Before an update: stops the app, keeps a read-only copy of its data and of
 * the installed version's files. Replaces the copy from any earlier update.
 */
export const appsSnapshot = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['id']);
    return { id: idParam(params) };
  },
  async run({ id }, sys) {
    const manifest = await loadManifest(sys, id);
    if (manifest.type !== 'docker-compose') throw new ActionError('invalid_params', 'Only Docker apps have versions');
    await requirePool(sys);
    await requireConfigured(sys, id);
    const data = dataDir(id);
    await requireDataSubvolume(sys, data);

    // Stopped, so databases are not copied halfway through a write.
    await sys.run(BIN.docker, compose(id, 'stop'), { timeoutMs: 5 * MINUTE });
    await deleteSnapshot(sys, id);
    if (!(await sys.exists(SNAPSHOTS))) await sys.mkdir(SNAPSHOTS, 0o700);
    await sys.run(BIN.btrfs, ['subvolume', 'snapshot', '-r', data, snapshotDir(id)], { timeoutMs: 10 * MINUTE });
    for (const name of VERSION_FILES) {
      const file = `${appDir(id)}/${name}`;
      if (await sys.exists(file)) await sys.writeFile(`${file}.previous`, await sys.readFile(file), 0o600);
    }
    return { version: await installedVersion(sys, id) };
  },
});

/** Puts an app back as it was before its last update: its data and its version. */
export const appsRollback = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['id']);
    return { id: idParam(params) };
  },
  async run({ id }, sys) {
    const manifest = await loadManifest(sys, id);
    if (manifest.type !== 'docker-compose') throw new ActionError('invalid_params', 'Only Docker apps have versions');
    await requirePool(sys);
    const dir = appDir(id);
    const snap = snapshotDir(id);
    if (!(await sys.exists(snap)) || !(await sys.exists(`${dir}/compose.yml.previous`))) {
      throw new ActionError('not_found', 'There is no earlier version to go back to');
    }
    await requireDataSubvolume(sys, snap);

    if (await sys.exists(`${dir}/compose.yml`)) {
      await sys.run(BIN.docker, compose(id, 'down', '--remove-orphans'), { timeoutMs: 10 * MINUTE });
    }
    const data = dataDir(id);
    if (await sys.exists(data)) {
      await requireDataSubvolume(sys, data);
      await sys.run(BIN.btrfs, ['subvolume', 'delete', data], { timeoutMs: 10 * MINUTE });
    }
    // A writable copy of the snapshot becomes the data again; the snapshot itself is kept until the next update.
    await sys.run(BIN.btrfs, ['subvolume', 'snapshot', snap, data], { timeoutMs: 10 * MINUTE });
    for (const name of VERSION_FILES) {
      const previous = `${dir}/${name}.previous`;
      if (await sys.exists(previous)) await sys.writeFile(`${dir}/${name}`, await sys.readFile(previous), 0o600);
    }
    await forgetPrevious(sys, id);
    await sys.run(BIN.docker, compose(id, 'up', '--detach', '--remove-orphans'), { timeoutMs: 15 * MINUTE });
    return { version: await installedVersion(sys, id) };
  },
});

/**
 * Downloads the app: Docker images, or the apt packages. Not serialized with
 * the other actions: a big download must not hold up folder or sharing changes.
 */
export const appsPull = action({
  mutating: false,
  validate(params) {
    onlyKeys(params, ['id']);
    return { id: idParam(params) };
  },
  async run({ id }, sys) {
    const manifest = await loadManifest(sys, id);
    if (manifest.type === 'docker-compose') {
      await requireConfigured(sys, id);
      await download(sys.run(BIN.docker, compose(id, 'pull', '--quiet'), { timeoutMs: 60 * MINUTE }));
      return { ok: true };
    }
    const apt = manifest.apt!;
    const missing: string[] = [];
    for (const pkg of apt.packages) if (!(await packageInstalled(sys, pkg))) missing.push(pkg);
    if (missing.length > 0) {
      await aptInstall(sys, missing, { recommends: false });
      const listFile = installedList(id);
      const before = (await sys.exists(listFile)) ? (await sys.readFile(listFile)).split('\n').filter(Boolean) : [];
      await sys.mkdir(APPS_DIR, 0o700);
      await sys.mkdir(appDir(id), 0o700);
      await sys.writeFile(listFile, [...new Set([...before, ...missing])].join('\n') + '\n', 0o600);
    }
    return { ok: true };
  },
});

export const appsStart = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['id']);
    return { id: idParam(params) };
  },
  async run({ id }, sys) {
    const manifest = await loadManifest(sys, id);
    if (manifest.type === 'docker-compose') {
      await requirePool(sys);
      await requireConfigured(sys, id);
      await sys.run(BIN.docker, compose(id, 'up', '--detach', '--remove-orphans'), { timeoutMs: 15 * MINUTE });
    } else {
      for (const unit of manifest.apt!.services) await sys.run(BIN.systemctl, ['enable', '--now', unit]);
    }
    return { ok: true };
  },
});

export const appsStop = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['id']);
    return { id: idParam(params) };
  },
  async run({ id }, sys) {
    const manifest = await loadManifest(sys, id);
    if (manifest.type === 'docker-compose') {
      await requireConfigured(sys, id);
      await sys.run(BIN.docker, compose(id, 'stop'), { timeoutMs: 5 * MINUTE });
    } else {
      for (const unit of manifest.apt!.services) await sys.run(BIN.systemctl, ['disable', '--now', unit], { allowFail: true });
    }
    return { ok: true };
  },
});

/**
 * Removes an app. Its data on the storage pool is only deleted when asked, and
 * only as the app's own subvolume. apt apps remove only the packages they added.
 */
export const appsRemove = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['id', 'deleteData']);
    return { id: idParam(params), deleteData: bool(params, 'deleteData', false) };
  },
  async run({ id, deleteData }, sys) {
    const manifest = await loadManifest(sys, id);
    const dir = appDir(id);

    if (manifest.type === 'docker-compose') {
      if ((await sys.exists(`${dir}/compose.yml`)) && (await dockerReady(sys))) {
        await sys.run(BIN.docker, compose(id, 'down', '--remove-orphans', '--rmi', 'all'), { timeoutMs: 10 * MINUTE });
      }
      let deletedData = false;
      if (deleteData) {
        const data = dataDir(id);
        if (await sys.exists(data)) {
          await requirePool(sys);
          await requireDataSubvolume(sys, data);
          await sys.run(BIN.btrfs, ['subvolume', 'delete', data], { timeoutMs: 10 * MINUTE });
          deletedData = true;
        }
      }
      if (await poolMounted(sys)) await deleteSnapshot(sys, id);
      await forgetPrevious(sys, id);
      for (const name of VERSION_FILES) await sys.removeFile(`${dir}/${name}`);
      await sys.removeDir(dir);
      return { deletedData };
    }

    const apt = manifest.apt!;
    for (const unit of apt.services) await sys.run(BIN.systemctl, ['disable', '--now', unit], { allowFail: true });
    const listFile = installedList(id);
    const ours = (await sys.exists(listFile)) ? (await sys.readFile(listFile)).split('\n').filter(Boolean) : [];
    const remove = ours.filter((p) => apt.packages.includes(p));
    if (remove.length > 0) {
      await sys.run(BIN.aptGet, [...APT_OPTIONS, 'remove', '-y', ...remove], { env: APT_ENV, timeoutMs: 15 * MINUTE });
    }
    await sys.removeFile(listFile);
    await sys.removeDir(dir);
    return { deletedData: false };
  },
});

export type AppRunState = 'running' | 'stopped' | 'partial' | 'missing';

export interface AppStatus {
  state: AppRunState;
  /** Installed version (Docker apps). */
  version: string | null;
  /** The version before the last update can be brought back. */
  canUndo: boolean;
}

/** Running state of each app from `docker ps` lines: "<project>\t<state>". */
export function parseDockerPs(stdout: string): Map<string, AppRunState> {
  const counts = new Map<string, { up: number; all: number }>();
  for (const line of stdout.split('\n')) {
    const [project, state] = line.trim().split('\t');
    if (!project?.startsWith('hb-') || !state) continue;
    const id = project.slice(3);
    const c = counts.get(id) ?? { up: 0, all: 0 };
    c.all++;
    if (state === 'running') c.up++;
    counts.set(id, c);
  }
  const out = new Map<string, AppRunState>();
  for (const [id, c] of counts) out.set(id, c.up === c.all ? 'running' : c.up === 0 ? 'stopped' : 'partial');
  return out;
}

export const appsStatus = action({
  mutating: false,
  validate(params) {
    onlyKeys(params, ['ids']);
    return { ids: strList(params, 'ids', APP_ID, 'app id', 100) };
  },
  async run({ ids }, sys) {
    const docker = await dockerReady(sys);
    let containers = new Map<string, AppRunState>();
    if (docker) {
      const ps = await sys.run(
        BIN.docker,
        ['ps', '--all', '--format', '{{.Label "com.docker.compose.project"}}\t{{.State}}'],
        { allowFail: true, timeoutMs: 15_000 },
      );
      if (ps.code === 0) containers = parseDockerPs(ps.stdout);
    }
    const apps: Record<string, AppStatus> = {};
    for (const id of ids) {
      let manifest: Manifest;
      try {
        manifest = await loadManifest(sys, id);
      } catch {
        apps[id] = { state: 'missing', version: null, canUndo: false };
        continue;
      }
      if (manifest.type === 'docker-compose') {
        apps[id] = {
          state: containers.get(id) ?? 'missing',
          version: await installedVersion(sys, id),
          canUndo: (await sys.exists(`${appDir(id)}/compose.yml.previous`)) && (await sys.exists(snapshotDir(id))),
        };
        continue;
      }
      let installed = true;
      for (const pkg of manifest.apt!.packages) installed &&= await packageInstalled(sys, pkg);
      if (!installed) {
        apps[id] = { state: 'missing', version: null, canUndo: false };
        continue;
      }
      const active = await Promise.all(
        manifest.apt!.services.map(async (unit) => {
          const r = await sys.run(BIN.systemctl, ['is-active', unit], { allowFail: true });
          return r.stdout.trim() === 'active';
        }),
      );
      const state = active.length === 0 || active.every(Boolean) ? 'running' : active.some(Boolean) ? 'partial' : 'stopped';
      apps[id] = { state, version: null, canUndo: false };
    }
    return { docker, apps };
  },
});

const MAX_LOG = 64 * 1024;

/** The app's recent log, for troubleshooting. */
export const appsLog = action({
  mutating: false,
  validate(params) {
    onlyKeys(params, ['id']);
    return { id: idParam(params) };
  },
  async run({ id }, sys) {
    const manifest = await loadManifest(sys, id);
    let text: string;
    if (manifest.type === 'docker-compose') {
      await requireConfigured(sys, id);
      const r = await sys.run(BIN.docker, compose(id, 'logs', '--no-color', '--timestamps', '--tail', '200'), {
        allowFail: true,
        timeoutMs: 20_000,
      });
      text = r.stdout + r.stderr;
    } else {
      const units = manifest.apt!.services.flatMap((u) => ['--unit', u]);
      const r = await sys.run(BIN.journalctl, [...units, '--lines', '200', '--no-pager', '--output', 'short-iso'], {
        allowFail: true,
        timeoutMs: 20_000,
      });
      text = r.stdout;
    }
    return { text: text.length > MAX_LOG ? text.slice(-MAX_LOG) : text };
  },
});
