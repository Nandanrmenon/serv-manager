import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import {
  compareVersions,
  systemRestartNeeded,
  systemUpdate,
  systemUpdateStatus,
} from '../src/actions/update.ts';
import { BIN, UPDATE_DIR, UPDATE_INBOX, UPDATE_KEY, UPDATE_SCRIPT } from '../src/constants.ts';
import { FakeSys } from './fake-sys.ts';

const keys = crypto.generateKeyPairSync('ed25519');
const PUB = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

/** A machine where the API has left a downloaded update in its inbox. */
function machine(opts: { version?: string; bundle?: string; damaged?: boolean; signer?: crypto.KeyObject; active?: boolean } = {}) {
  const version = opts.version ?? '0.2.0';
  const bundle = opts.bundle ?? 'pretend tarball';
  const manifest = JSON.stringify({
    version,
    bundle: `hornbillos-${version}.tar.gz`,
    sha256: crypto.createHash('sha256').update(bundle).digest('hex'),
    size: bundle.length,
  });
  const sys = new FakeSys();
  sys.files.set(UPDATE_KEY, PUB);
  sys.files.set(`${UPDATE_INBOX}/hornbillos-update.json`, manifest);
  sys.files.set(
    `${UPDATE_INBOX}/hornbillos-update.json.sig`,
    crypto.sign(null, Buffer.from(manifest), opts.signer ?? keys.privateKey).toString('base64'),
  );
  sys.files.set(`${UPDATE_INBOX}/hornbillos-${version}.tar.gz`, opts.damaged ? `${bundle}!` : bundle);
  sys.on(BIN.install, (args) => {
    sys.files.set(args.at(-1)!, sys.files.get(args.at(-2)!)!);
    return {};
  });
  sys.on(BIN.sha256sum, (args) => ({
    stdout: `${crypto.createHash('sha256').update(sys.files.get(args[0]!)!).digest('hex')}  ${args[0]}\n`,
  }));
  sys.on(BIN.systemctl, (args) => (args[0] === 'is-active' ? { stdout: opts.active ? 'active\n' : 'inactive\n', code: opts.active ? 0 : 3 } : {}));
  return sys;
}

const run = (sys: FakeSys, version = '0.2.0', current = '0.1.0') =>
  (systemUpdate.run as (p: { version: string }, s: FakeSys, c: string) => Promise<unknown>)({ version }, sys, current);

test('a signed, newer update is copied out of reach of the API and installed in its own unit', async () => {
  const sys = machine();
  await run(sys);
  const start = sys.calls.find((c) => c.file === BIN.systemdRun);
  assert.ok(start, 'started');
  assert.deepEqual(start.args.slice(-3), [UPDATE_SCRIPT, `${UPDATE_DIR}/incoming/hornbillos-0.2.0.tar.gz`, '0.2.0']);
  assert.ok(start.args.includes('--unit=hornbillos-update'));
  // Root works on its own copies, made before anything is checked.
  assert.ok(sys.commands().some((c) => c.startsWith('install -m 0600 -o root -g root /var/lib/hornbillos/updates/hornbillos-update.json ')));
  assert.equal(JSON.parse(sys.files.get(`${UPDATE_DIR}/status.json`)!).state, 'running');
});

test('anything not signed with the release key is refused before it runs', async () => {
  const forged = machine({ signer: crypto.generateKeyPairSync('ed25519').privateKey });
  await assert.rejects(run(forged), { code: 'bad_signature' });
  assert.equal(forged.calls.some((c) => c.file === BIN.systemdRun), false);

  const damaged = machine({ damaged: true });
  await assert.rejects(run(damaged), { code: 'bad_download' });
  assert.equal(damaged.calls.some((c) => c.file === BIN.systemdRun), false);

  await assert.rejects(run(machine({ version: '0.1.0' }), '0.1.0'), { code: 'not_newer' }, 'no going back to an older version');
  await assert.rejects(run(machine(), '0.3.0'), { code: 'bad_manifest' }, 'not the version asked for');
  await assert.rejects(run(machine({ active: true })), { code: 'busy' });
  assert.throws(() => systemUpdate.validate({ version: '1.0; rm -rf /' }), { code: 'invalid_params' });
});

test('an update that died without finishing is reported as failed', async () => {
  const sys = machine();
  assert.equal(((await systemUpdateStatus.run(undefined, sys)) as any).state, 'idle');
  sys.files.set(`${UPDATE_DIR}/status.json`, JSON.stringify({ state: 'running', from: '0.1.0', to: '0.2.0', message: null, finishedAt: null }));
  const status = (await systemUpdateStatus.run(undefined, sys)) as any;
  assert.equal(status.state, 'failed');
  assert.match(status.message, /stopped before it finished/);
});

test('a restart is needed when Ubuntu says so', async () => {
  const sys = new FakeSys();
  assert.deepEqual(await systemRestartNeeded.run(undefined, sys), { needed: false, packages: [] });
  sys.files.set('/run/reboot-required', '*** System restart required ***');
  sys.files.set('/run/reboot-required.pkgs', 'linux-image-6.8.0-60-generic\nlinux-base\nlinux-base\n');
  assert.deepEqual(await systemRestartNeeded.run(undefined, sys), {
    needed: true,
    packages: ['linux-image-6.8.0-60-generic', 'linux-base'],
  });
});

test('helper and API agree on version order', () => {
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1);
});
