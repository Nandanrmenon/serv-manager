import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { ActivityLog } from '../src/services/activity.ts';
import { openDatabase } from '../src/db/database.ts';
import { MockHelper } from '../src/helper/mock.ts';
import { compareVersions, UpdateService, verifyManifest } from '../src/services/updates.ts';
import { PRODUCT_VERSION } from '../src/version.ts';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

const silent = { warn() {}, info() {}, error() {}, debug() {} } as any;
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const sign = (data: Buffer, key = privateKey) => crypto.sign(null, data, key).toString('base64');

function release(version: string, bundle: Buffer) {
  const manifest = Buffer.from(
    JSON.stringify({
      version,
      bundle: `hornbillos-${version}.tar.gz`,
      sha256: crypto.createHash('sha256').update(bundle).digest('hex'),
      size: bundle.length,
      notes: 'Better things.',
      published: '2026-12-20T10:00:00Z',
    }),
  );
  return { manifest, sig: sign(manifest) };
}

/** Serves files like a GitHub release does. */
async function releaseServer(files: Record<string, Buffer | string>) {
  const srv = http.createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '/').slice(1));
    const body = files[name];
    if (body === undefined) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.end(body);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  cleanup.push(() => new Promise<void>((r) => srv.close(() => r())));
  return `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`;
}

function service(updateUrl: string, keyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hornbill-m9-'));
  const keyFile = path.join(dataDir, 'update-key.pub');
  fs.writeFileSync(keyFile, keyPem);
  const db = openDatabase(dataDir);
  const helper = new MockHelper({ speed: 0 });
  cleanup.push(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const updates = new UpdateService(
    { db, helper, activity: new ActivityLog(db), dataDir, updateUrl, keyFile, mock: false },
    silent,
  );
  return { updates, helper, dataDir };
}

const until = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out');
};

test('versions are ordered as people expect', () => {
  assert.equal(compareVersions('0.2.0', '0.1.9'), 1);
  assert.equal(compareVersions('0.10.0', '0.9.0'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0-beta.2'), 1);
  assert.equal(compareVersions('1.0.0-beta.10', '1.0.0-beta.9'), 1);
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(compareVersions('0.1.0', '0.2.0'), -1);
});

test('only a correctly signed, well-formed description is accepted', () => {
  const { manifest, sig } = release('9.0.0', Buffer.from('bundle'));
  assert.equal(verifyManifest(manifest, sig, publicKey).version, '9.0.0');

  const tampered = Buffer.from(manifest.toString().replace('9.0.0', '9.0.1'));
  assert.throws(() => verifyManifest(tampered, sig, publicKey), /not signed by HornbillOS/);
  const other = crypto.generateKeyPairSync('ed25519');
  assert.throws(() => verifyManifest(manifest, sign(manifest, other.privateKey), publicKey), /not signed/);

  const sneaky = Buffer.from(JSON.stringify({ ...JSON.parse(manifest.toString()), bundle: '../../etc/passwd' }));
  assert.throws(() => verifyManifest(sneaky, sign(sneaky), publicKey), /not valid/);
});

test('a newer release is offered, downloaded, checked and handed to the helper', async () => {
  const bundle = crypto.randomBytes(200_000);
  const { manifest, sig } = release('9.0.0', bundle);
  const url = await releaseServer({
    'hornbillos-update.json': manifest,
    'hornbillos-update.json.sig': sig,
    'hornbillos-9.0.0.tar.gz': bundle,
  });
  const { updates, helper, dataDir } = service(url);

  const state = await updates.check();
  assert.equal(state.checkError, null);
  assert.equal(state.current, PRODUCT_VERSION);
  assert.equal(state.available?.version, '9.0.0');
  assert.equal(state.available?.notes, 'Better things.');

  await updates.install(null as any); // started by the system: no account in this test database
  await until(() => helper.update.state !== 'idle');
  assert.equal(helper.update.to, '9.0.0');
  const inbox = path.join(dataDir, 'updates');
  assert.deepEqual(fs.readFileSync(path.join(inbox, 'hornbillos-9.0.0.tar.gz')), bundle);
  assert.deepEqual(fs.readFileSync(path.join(inbox, 'hornbillos-update.json')), manifest);
  assert.equal(fs.readFileSync(path.join(inbox, 'hornbillos-update.json.sig'), 'utf8'), sig);
});

test('a damaged download is refused and never reaches the helper', async () => {
  const bundle = crypto.randomBytes(50_000);
  const { manifest, sig } = release('9.0.0', bundle);
  const damaged = Buffer.from(bundle);
  damaged[100] ^= 0xff;
  const url = await releaseServer({
    'hornbillos-update.json': manifest,
    'hornbillos-update.json.sig': sig,
    'hornbillos-9.0.0.tar.gz': damaged,
  });
  const { updates, helper, dataDir } = service(url);
  await updates.check();
  await updates.install(null as any); // started by the system: no account in this test database
  await until(async () => (await updates.state()).install.state !== 'downloading');
  assert.equal(helper.update.state, 'idle');
  assert.equal(fs.existsSync(path.join(dataDir, 'updates', 'hornbillos-9.0.0.tar.gz')), false);
});

test('checks say plainly when there is no release or the server has no key', async () => {
  const empty = await releaseServer({});
  assert.equal((await service(empty).updates.check()).checkError, 'No HornbillOS release has been published yet.');

  const { manifest, sig } = release(PRODUCT_VERSION, Buffer.from('same'));
  const same = await releaseServer({ 'hornbillos-update.json': manifest, 'hornbillos-update.json.sig': sig });
  const current = await service(same).updates.check();
  assert.equal(current.available, null, 'up to date');

  const noKey = service(same, 'not a key');
  const state = await noKey.updates.check();
  assert.equal(state.configured, false);
  assert.match(state.checkError ?? '', /not set up/);
});
