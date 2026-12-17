import crypto from 'node:crypto';
import fs from 'node:fs';
import { BIN, UPDATE_DIR, UPDATE_INBOX, UPDATE_KEY, UPDATE_SCRIPT, UPDATE_UNIT } from '../constants.ts';
import { ActionError, type Sys } from '../sys.ts';
import { onlyKeys, str } from '../validate.ts';
import { action } from './types.ts';

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const BUNDLE = /^hornbillos-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.tar\.gz$/;
const MANIFEST = 'hornbillos-update.json';
const STATUS = `${UPDATE_DIR}/status.json`;
const INCOMING = `${UPDATE_DIR}/incoming`;

/** The version installed now: this helper's own package.json. */
export function installedVersion(): string {
  const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
  return pkg.version;
}

/** Same order as the API: 1.2.10 > 1.2.9, 1.0.0 > 1.0.0-beta.1. */
export function compareVersions(a: string, b: string): number {
  const [coreA = '', preA] = a.split(/-(.*)/s);
  const [coreB = '', preB] = b.split(/-(.*)/s);
  const pa = coreA.split('.').map(Number);
  const pb = coreB.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  if (preA === preB) return 0;
  if (preA === undefined) return 1;
  if (preB === undefined) return -1;
  return preA.localeCompare(preB, 'en', { numeric: true });
}

interface Manifest {
  version: string;
  bundle: string;
  sha256: string;
}

/**
 * Checks the release signature itself: the API runs unprivileged and is not
 * trusted to say what root installs.
 */
export function verifySigned(manifest: string, signature: string, publicKeyPem: string): Manifest {
  let key: crypto.KeyObject;
  try {
    key = crypto.createPublicKey(publicKeyPem);
  } catch {
    throw new ActionError('not_configured', 'This server has no valid release key, so it cannot install updates');
  }
  const sig = Buffer.from(signature.trim(), 'base64');
  if (sig.length !== 64 || !crypto.verify(null, Buffer.from(manifest, 'utf8'), key, sig)) {
    throw new ActionError('bad_signature', 'The update is not signed by HornbillOS, so it was not installed');
  }
  const m = JSON.parse(manifest) as Partial<Manifest>;
  if (
    typeof m.version !== 'string' || !VERSION.test(m.version) ||
    typeof m.bundle !== 'string' || !BUNDLE.test(m.bundle) ||
    typeof m.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(m.sha256)
  ) {
    throw new ActionError('bad_manifest', 'The update description is not valid');
  }
  return { version: m.version, bundle: m.bundle, sha256: m.sha256 };
}

async function unitActive(sys: Sys): Promise<boolean> {
  const { stdout } = await sys.run(BIN.systemctl, ['is-active', `${UPDATE_UNIT}.service`], { allowFail: true });
  return ['active', 'activating', 'deactivating'].includes(stdout.trim());
}

/** Copies a file the API left into the root-only folder, so it cannot change under us. */
async function take(sys: Sys, name: string): Promise<string> {
  const dest = `${INCOMING}/${name}`;
  await sys.run(BIN.install, ['-m', '0600', '-o', 'root', '-g', 'root', `${UPDATE_INBOX}/${name}`, dest]);
  return dest;
}

export const systemUpdate = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['version']);
    return { version: str(params, 'version', VERSION, 'version') };
  },
  async run({ version }, sys, current = installedVersion()) {
    if (await unitActive(sys)) throw new ActionError('busy', 'An update is already being installed');
    await sys.mkdir(UPDATE_DIR, 0o700);
    await sys.mkdir(INCOMING, 0o700);

    const manifestFile = await take(sys, MANIFEST);
    const sigFile = await take(sys, `${MANIFEST}.sig`);
    const m = verifySigned(await sys.readFile(manifestFile), await sys.readFile(sigFile), await sys.readFile(UPDATE_KEY));
    if (m.version !== version) throw new ActionError('bad_manifest', `The update is for ${m.version}, not ${version}`);
    if (compareVersions(m.version, current) <= 0) {
      throw new ActionError('not_newer', `HornbillOS ${current} is already installed`);
    }

    const bundle = await take(sys, m.bundle);
    const { stdout } = await sys.run(BIN.sha256sum, [bundle]);
    if (stdout.split(/\s+/)[0] !== m.sha256) {
      await sys.removeFile(bundle);
      throw new ActionError('bad_download', 'The downloaded update is damaged');
    }

    // Written before the job starts, so whoever asks next sees it running.
    await sys.writeFile(
      STATUS,
      JSON.stringify({ state: 'running', from: current, to: m.version, message: null, finishedAt: null }),
      0o600,
    );
    await sys.run(BIN.systemctl, ['reset-failed', `${UPDATE_UNIT}.service`], { allowFail: true });
    await sys.run(BIN.systemdRun, [
      `--unit=${UPDATE_UNIT}`,
      '--collect',
      '--description=HornbillOS update',
      UPDATE_SCRIPT,
      bundle,
      m.version,
    ]);
    return {};
  },
});

export const systemUpdateStatus = action({
  mutating: false,
  validate(params) {
    onlyKeys(params, []);
  },
  async run(_params, sys) {
    const idle = { state: 'idle', from: null, to: null, message: null, finishedAt: null };
    if (!(await sys.exists(STATUS))) return idle;
    let status: { state: string; from: string | null; to: string | null; message: string | null; finishedAt: string | null };
    try {
      status = JSON.parse(await sys.readFile(STATUS));
    } catch {
      return idle;
    }
    // The job ended without saying how (the machine lost power, say).
    if (status.state === 'running' && !(await unitActive(sys))) {
      return {
        ...status,
        state: 'failed',
        message: `The update to ${status.to} stopped before it finished. Check that HornbillOS works; if not, run the update again.`,
        finishedAt: status.finishedAt ?? new Date().toISOString(),
      };
    }
    return status;
  },
});

export const systemRestartNeeded = action({
  mutating: false,
  validate(params) {
    onlyKeys(params, []);
  },
  async run(_params, sys) {
    if (!(await sys.exists('/run/reboot-required'))) return { needed: false, packages: [] };
    const pkgs = (await sys.exists('/run/reboot-required.pkgs')) ? await sys.readFile('/run/reboot-required.pkgs') : '';
    return { needed: true, packages: [...new Set(pkgs.split('\n').map((l) => l.trim()).filter(Boolean))] };
  },
});

export const systemRestart = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, []);
  },
  async run(_params, sys) {
    // A few seconds' delay, so the API can answer before the machine goes down.
    await sys.run(BIN.systemdRun, ['--on-active=5', '--unit=hornbillos-restart', '--collect', BIN.systemctl, 'reboot']);
    return {};
  },
});
