import fs from 'node:fs';
import path from 'node:path';

/**
 * The App Store catalog as the API shows it. The root helper reads the same
 * files again and checks everything it acts on; this side is for display and
 * for checking settings early, with friendly messages.
 */

export type SettingSpec =
  | { key: string; type: 'port'; label: string; description: string | null; default: number }
  | {
      key: string;
      type: 'folder';
      label: string;
      description: string | null;
      /** Name of the folder suggested first. */
      default: string | null;
      access: 'view' | 'edit';
    }
  | { key: string; type: 'secret' };

export interface CatalogApp {
  id: string;
  name: string;
  /** Exact version this catalog installs (Docker apps); null for apt apps, which Ubuntu updates. */
  version: string | null;
  summary: string;
  description: string;
  category: string;
  icon: string;
  website: string | null;
  type: 'docker-compose' | 'apt';
  /** Where the app's own page is: a port setting, or a fixed port. */
  /** embed: the app's page works inside a desktop window (it allows being framed); otherwise it opens in a browser tab. */
  web: { portSetting: string | null; fixedPort: number | null; scheme: 'http' | 'https'; path: string; embed: boolean } | null;
  fixedPorts: number[];
  settings: SettingSpec[];
  /** Shown after installing. */
  notes: string | null;
  /** What changes in this version, shown before updating. */
  updateNotes: string | null;
  /** Docker apps keep their data on the storage drives. */
  needsStorage: boolean;
}

const ID = /^[a-z0-9][a-z0-9-]{1,31}$/;

function text(m: Record<string, unknown>, key: string, fallback?: string): string {
  const v = m[key];
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (fallback !== undefined) return fallback;
  throw new Error(`"${key}" is missing`);
}

const optText = (m: Record<string, unknown>, key: string) => (typeof m[key] === 'string' ? (m[key] as string) : null);

function setting(raw: unknown): SettingSpec {
  const s = raw as Record<string, unknown>;
  const key = text(s, 'key');
  switch (s.type) {
    case 'port':
      if (!Number.isInteger(s.default)) throw new Error(`port ${key} needs a default`);
      return { key, type: 'port', label: text(s, 'label', 'Port'), description: optText(s, 'description'), default: s.default as number };
    case 'folder':
      return {
        key,
        type: 'folder',
        label: text(s, 'label', 'Folder'),
        description: optText(s, 'description'),
        default: optText(s, 'default'),
        access: s.access === 'edit' ? 'edit' : 'view',
      };
    case 'secret':
      return { key, type: 'secret' };
    default:
      throw new Error(`setting ${key} has an unknown type`);
  }
}

export function parseCatalogApp(id: string, raw: unknown): CatalogApp {
  const m = raw as Record<string, unknown>;
  if (m.id !== id) throw new Error('id does not match the folder name');
  if (m.type !== 'docker-compose' && m.type !== 'apt') throw new Error('unknown type');
  const webRaw = m.web as Record<string, unknown> | undefined;
  const settings = ((m.settings as unknown[]) ?? []).map(setting);
  const web = webRaw
    ? {
        portSetting: typeof webRaw.port === 'string' ? webRaw.port : null,
        fixedPort: Number.isInteger(webRaw.fixedPort) ? (webRaw.fixedPort as number) : null,
        scheme: webRaw.scheme === 'https' ? ('https' as const) : ('http' as const),
        path: typeof webRaw.path === 'string' ? webRaw.path : '/',
        embed: webRaw.embed === true,
      }
    : null;
  if (web?.portSetting && !settings.some((s) => s.key === web.portSetting && s.type === 'port')) {
    throw new Error(`web.port names no port setting`);
  }
  const version = m.type === 'docker-compose' ? text(m, 'version') : null;
  return {
    id,
    name: text(m, 'name'),
    version,
    summary: text(m, 'summary'),
    description: text(m, 'description', ''),
    category: text(m, 'category', 'tools'),
    icon: text(m, 'icon', 'apps'),
    website: optText(m, 'website'),
    type: m.type,
    web,
    fixedPorts: Array.isArray(m.fixedPorts) ? (m.fixedPorts as unknown[]).filter(Number.isInteger).map(Number) : [],
    settings,
    notes: optText(m, 'notes'),
    updateNotes: optText(m, 'updateNotes'),
    needsStorage: m.type === 'docker-compose',
  };
}

/** Reads every app in the catalog folder. A broken entry is skipped (and reported), never fatal. */
export function loadCatalog(dir: string, warn: (msg: string) => void = () => undefined): Map<string, CatalogApp> {
  const apps = new Map<string, CatalogApp>();
  if (!fs.existsSync(dir)) {
    warn(`App catalog not found at ${dir}`);
    return apps;
  }
  for (const id of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, id, 'app.json');
    if (!ID.test(id) || !fs.existsSync(file)) continue;
    try {
      apps.set(id, parseCatalogApp(id, JSON.parse(fs.readFileSync(file, 'utf8'))));
    } catch (err) {
      warn(`Skipping catalog entry ${id}: ${(err as Error).message}`);
    }
  }
  return apps;
}
