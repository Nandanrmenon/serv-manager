import path from 'node:path';
import { CATALOG_DIR } from './constants.ts';
import { ActionError, type Sys } from './sys.ts';

/** App ids: also the catalog folder name and, as "hb-<id>", the compose project name. */
export const APP_ID = /^[a-z0-9][a-z0-9-]{1,31}$/;

const SETTING_KEY = /^[a-z][a-z0-9_]{0,30}$/;
const DATA_DIR = /^[a-z0-9][a-z0-9-]{0,31}$/;
const PACKAGE = /^[a-z0-9][a-z0-9+.-]{1,62}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/;
const UNIT = /^[a-zA-Z0-9@_.-]{1,80}\.(?:service|socket|timer)$/;

/** Variables every compose file gets; settings may not reuse these names. */
const BUILT_IN = new Set(['APP_DATA', 'APP_UID', 'APP_GID', 'TZ']);

export type SettingSpec =
  | { key: string; type: 'port' }
  | { key: string; type: 'folder'; access: 'view' | 'edit' }
  | { key: string; type: 'secret' };

/** The parts of an app's manifest the helper acts on. The UI's text is the API's business. */
export interface Manifest {
  id: string;
  /** The app version this catalog entry installs (Docker apps). Changes only with a new catalog. */
  version: string | null;
  type: 'docker-compose' | 'apt';
  dataDirs: string[];
  settings: SettingSpec[];
  apt: { packages: string[]; services: string[] } | null;
}

/** The variable a setting becomes in compose.yml. */
export const envName = (key: string) => key.toUpperCase();

function bad(id: string, problem: string): never {
  throw new ActionError('bad_catalog', `The catalog entry for "${id}" is not valid: ${problem}`);
}

function list(id: string, value: unknown, pattern: RegExp, what: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 32) bad(id, `${what} must be a list`);
  for (const item of value) {
    if (typeof item !== 'string' || !pattern.test(item)) bad(id, `invalid ${what} ${JSON.stringify(item)}`);
  }
  return value as string[];
}

/** Checks a parsed app.json. Exported for tests. */
export function parseManifest(id: string, raw: unknown): Manifest {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) bad(id, 'not an object');
  const m = raw as Record<string, unknown>;
  if (m.id !== id) bad(id, 'its id does not match its folder');
  if (m.type !== 'docker-compose' && m.type !== 'apt') bad(id, 'type must be "docker-compose" or "apt"');

  const rawSettings = m.settings ?? [];
  if (!Array.isArray(rawSettings) || rawSettings.length > 16) bad(id, 'settings must be a list');
  const names = new Set<string>();
  const claim = (name: string) => {
    if (BUILT_IN.has(name) || names.has(name)) bad(id, `setting name ${name} is used twice`);
    names.add(name);
  };
  const settings = rawSettings.map((s: unknown): SettingSpec => {
    const spec = (typeof s === 'object' && s !== null ? s : {}) as Record<string, unknown>;
    const key = spec.key;
    if (typeof key !== 'string' || !SETTING_KEY.test(key)) bad(id, `invalid setting key ${JSON.stringify(key)}`);
    claim(envName(key));
    switch (spec.type) {
      case 'port':
      case 'secret':
        return { key, type: spec.type };
      case 'folder':
        if (spec.access !== 'view' && spec.access !== 'edit') bad(id, `folder setting ${key} needs access "view" or "edit"`);
        claim(`${envName(key)}_GID`);
        return { key, type: 'folder', access: spec.access };
      default:
        return bad(id, `setting ${key} has an unknown type`);
    }
  });

  let apt: Manifest['apt'] = null;
  if (m.type === 'apt') {
    const a = (typeof m.apt === 'object' && m.apt !== null ? m.apt : {}) as Record<string, unknown>;
    const packages = list(id, a.packages, PACKAGE, 'package');
    if (packages.length === 0) bad(id, 'an apt app needs at least one package');
    apt = { packages, services: list(id, a.services, UNIT, 'service') };
    if (settings.length > 0) bad(id, 'apt apps have no settings');
  }

  let version: string | null = null;
  if (m.type === 'docker-compose') {
    if (typeof m.version !== 'string' || !VERSION.test(m.version)) bad(id, 'a Docker app needs a "version"');
    version = m.version;
  }

  return { id, version, type: m.type, dataDirs: list(id, m.dataDirs, DATA_DIR, 'data folder'), settings, apt };
}

export function catalogPath(id: string, file: 'app.json' | 'compose.yml'): string {
  if (!APP_ID.test(id)) throw new ActionError('invalid_params', 'Invalid app id');
  return path.posix.join(CATALOG_DIR, id, file);
}

export async function loadManifest(sys: Sys, id: string): Promise<Manifest> {
  const file = catalogPath(id, 'app.json');
  if (!(await sys.exists(file))) throw new ActionError('not_found', `There is no app called "${id}"`);
  let raw: unknown;
  try {
    raw = JSON.parse(await sys.readFile(file));
  } catch {
    bad(id, 'app.json is not valid JSON');
  }
  return parseManifest(id, raw);
}
