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
  /** Allow cross-origin requests (only needed when the UI runs from `flutter run`). */
  devCors: boolean;
  sessionTtlHours: number;
}

function env(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === '' ? undefined : value;
}

export function loadConfig(): Config {
  const isLinux = process.platform === 'linux';
  const system = (env('HORNBILL_SYSTEM') ?? (isLinux ? 'real' : 'mock')) as SystemMode;
  if (system !== 'mock' && system !== 'real') {
    throw new Error(`HORNBILL_SYSTEM must be "mock" or "real", got "${system}"`);
  }
  const production = process.env.NODE_ENV === 'production';

  return {
    host: env('HORNBILL_HOST') ?? '0.0.0.0',
    port: Number(env('HORNBILL_PORT') ?? (production ? 80 : 8080)),
    dataDir: path.resolve(env('HORNBILL_DATA_DIR') ?? (production ? '/var/lib/hornbillos' : '.data')),
    uiDir: env('HORNBILL_UI_DIR') ?? (production ? '/usr/share/hornbillos/ui' : ''),
    helperSocket: env('HORNBILL_HELPER_SOCKET') ?? '/run/hornbillos/helper.sock',
    system,
    devCors: env('HORNBILL_DEV_CORS') === '1' || !production,
    sessionTtlHours: Number(env('HORNBILL_SESSION_TTL_HOURS') ?? 24 * 7),
  };
}
