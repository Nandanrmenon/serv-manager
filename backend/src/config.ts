import path from 'node:path';

export type SystemMode = 'mock' | 'real';

export interface Config {
  host: string;
  port: number;
  /** Where SQLite and other state live. */
  dataDir: string;
  /** Built Flutter web app to serve at "/". Empty = do not serve a UI. */
  uiDir: string;
  /** Unix socket of the root helper. */
  helperSocket: string;
  /** mock = fake data for UI work on any OS; real = talk to this Linux machine. */
  system: SystemMode;
  /** App Store catalog (catalog/ in this repo; installed to /usr/share/hornbillos/catalog). */
  catalogDir: string;
  /** Allow cross-origin requests (only needed when the UI runs from `flutter run`). */
  devCors: boolean;
  sessionTtlHours: number;
  /** Where HornbillOS updates are published: hornbillos-update.json and its .sig live here. */
  updateUrl: string;
  /** Public key that signs updates (installed from packaging/update-key.pub). */
  updateKeyFile: string;
}

function env(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === '' ? undefined : value;
}

export function loadConfig(): Config {
  const production = process.env.NODE_ENV === 'production';
  // Only the installed service talks to the real machine by default. A developer's
  // own computer gets the mock unless they ask otherwise (HORNBILL_SYSTEM=real),
  // so running the API locally can never format or change real drives.
  const system = (env('HORNBILL_SYSTEM') ?? (production && process.platform === 'linux' ? 'real' : 'mock')) as SystemMode;
  if (system !== 'mock' && system !== 'real') {
    throw new Error(`HORNBILL_SYSTEM must be "mock" or "real", got "${system}"`);
  }

  return {
    host: env('HORNBILL_HOST') ?? '0.0.0.0',
    port: Number(env('HORNBILL_PORT') ?? (production ? 80 : 8080)),
    dataDir: path.resolve(env('HORNBILL_DATA_DIR') ?? (production ? '/var/lib/hornbillos' : '.data')),
    uiDir: env('HORNBILL_UI_DIR') ?? (production ? '/usr/share/hornbillos/ui' : ''),
    helperSocket: env('HORNBILL_HELPER_SOCKET') ?? '/run/hornbillos/helper.sock',
    system,
    catalogDir: path.resolve(
      env('HORNBILL_CATALOG_DIR') ??
        (production ? '/usr/share/hornbillos/catalog' : path.join(import.meta.dirname, '../../catalog')),
    ),
    devCors: env('HORNBILL_DEV_CORS') === '1' || !production,
    sessionTtlHours: Number(env('HORNBILL_SESSION_TTL_HOURS') ?? 24 * 7),
    updateUrl: env('HORNBILL_UPDATE_URL') ?? 'https://github.com/Nandanrmenon/serv-manager/releases/latest/download/',
    updateKeyFile: path.resolve(
      env('HORNBILL_UPDATE_KEY') ??
        (production ? '/usr/lib/hornbillos/update-key.pub' : path.join(import.meta.dirname, '../../packaging/update-key.pub')),
    ),
  };
}
