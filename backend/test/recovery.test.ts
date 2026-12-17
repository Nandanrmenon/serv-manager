import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { MockHelper, type MockScenario } from '../src/helper/mock.ts';
import { buildServer } from '../src/server.ts';
import { assessHealth, type SmartReport } from '../src/storage/health.ts';
import { MockSystem } from '../src/system/mock.ts';

process.env.HORNBILL_LOG_LEVEL = 'silent';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

/** A server whose drives start in a given state, with administrator "alex" signed in. */
async function server(scenario?: MockScenario) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hornbill-m7-'));
  const helper = new MockHelper({ speed: 0, scenario });
  const { app, ctx } = await buildServer(
    { ...loadConfig(), system: 'mock', dataDir, uiDir: '' },
    { helper, system: new MockSystem(helper), jobPollMs: 2 },
  );
  cleanup.push(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup/admin',
    payload: { username: 'alex', displayName: 'Alex Morgan', password: 'alex-password' },
  });
  const token = setup.json().token as string;
  const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) => {
    const res = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
    return { status: res.statusCode, body: res.body ? (res.json() as any) : null };
  };
  const api = {
    get: (url: string) => call('GET', url),
    post: (url: string, body: object = {}) => call('POST', url, body),
    del: (url: string) => call('DELETE', url),
    async job(res: { status: number; body: any }) {
      assert.equal(res.status, 202, JSON.stringify(res.body));
      for (let i = 0; i < 1000; i++) {
        const { body } = await api.get(`/api/jobs/${res.body.job.id}`);
        if (body.job.status !== 'running') return body.job;
        await new Promise((r) => setTimeout(r, 3));
      }
      throw new Error('job did not finish');
    },
  };
  return { api, helper, ctx };
}

const disk = (body: any, name: string) => body.disks.find((d: any) => d.name === name);

// ---- health verdicts --------------------------------------------------------

const healthy: SmartReport = {
  path: '/dev/sda', supported: true, asleep: false, passed: true, temperature: 36, powerOnHours: 20_000,
  reallocated: 0, pending: 0, uncorrectable: 0, crcErrors: 0,
  percentUsed: null, availableSpare: null, spareThreshold: null, mediaErrors: null, criticalWarning: null,
};
const noErrors = { write: 0, read: 0, flush: 0, corruption: 0, generation: 0 };

test('drive health: good, watch, failing and unknown', () => {
  assert.deepEqual(assessHealth(healthy, noErrors, 'hdd', true).status, 'good');
  assert.deepEqual(assessHealth(healthy, noErrors, 'hdd', true).reasons, []);

  const worn = assessHealth({ ...healthy, reallocated: 3 }, noErrors, 'hdd', true);
  assert.equal(worn.status, 'watch');
  assert.match(worn.reasons[0]!, /3 worn-out parts/);

  const unreadable = assessHealth({ ...healthy, pending: 8, reallocated: 3 }, noErrors, 'hdd', true);
  assert.equal(unreadable.status, 'failing');
  assert.match(unreadable.reasons[0]!, /8 parts of the drive can no longer be read/, 'the worst reason comes first');

  assert.equal(assessHealth({ ...healthy, passed: false }, undefined, 'hdd', false).status, 'failing');
  assert.equal(assessHealth({ ...healthy, temperature: 58 }, undefined, 'hdd', false).status, 'watch');
  assert.equal(assessHealth({ ...healthy, temperature: 58 }, undefined, 'nvme', false).status, 'good');

  const nvme = { ...healthy, reallocated: null, pending: null, uncorrectable: null, crcErrors: null };
  assert.equal(assessHealth({ ...nvme, percentUsed: 92 }, undefined, 'nvme', false).status, 'watch');
  assert.equal(assessHealth({ ...nvme, percentUsed: 104 }, undefined, 'nvme', false).status, 'failing');
  assert.equal(assessHealth({ ...nvme, availableSpare: 5, spareThreshold: 10 }, undefined, 'nvme', false).status, 'failing');
  assert.equal(assessHealth({ ...nvme, criticalWarning: 4 }, undefined, 'nvme', false).status, 'failing');

  const repaired = assessHealth(healthy, { ...noErrors, corruption: 2 }, 'hdd', true);
  assert.equal(repaired.status, 'watch');
  assert.match(repaired.reasons[0]!, /damaged data 2 times\. HornbillOS repaired it/);

  const usb = assessHealth({ ...healthy, supported: false, passed: null }, undefined, 'usb', false);
  assert.equal(usb.status, 'unknown');
  assert.match(usb.reasons[0]!, /USB adapter/);
  // Errors btrfs saw still count when the drive itself says nothing.
  assert.equal(assessHealth(undefined, { ...noErrors, read: 4 }, 'usb', true).status, 'watch');
});

// ---- recovery, end to end on the mock helper --------------------------------

test('a mirror that lost a drive is opened from the other, then a new drive takes its place', async () => {
  const { api, ctx, helper } = await server('degraded');

  let { body } = await api.get('/api/storage');
  assert.equal(body.pool.state, 'ready', 'opened without waiting for anyone');
  assert.equal(body.pool.missingDevices, true);
  assert.equal(body.pool.degraded, true);
  assert.deepEqual(body.pool.devices.map((d: any) => d.path), ['/dev/sda', null]);
  assert.ok(
    ctx.activity.list().some((e) => /A storage drive is missing\. Storage was opened/.test(e.message)),
    'the activity log says what happened',
  );

  // Adding a drive is the wrong fix while one is missing; replacing it is the right one.
  assert.equal((await api.post('/api/storage/disks', { device: '/dev/sdd' })).body.error, 'degraded');
  const job = await api.job(await api.post('/api/storage/replace', { devid: 2, device: '/dev/sdd' }));
  assert.equal(job.status, 'succeeded', job.error);
  assert.match(job.message, /protected again/);

  ({ body } = await api.get('/api/storage'));
  assert.equal(body.pool.missingDevices, false);
  assert.equal(body.pool.degraded, false);
  assert.equal(body.pool.restartNeeded, false, 'storage was opened normally again');
  assert.equal(body.pool.dataProfile, 'raid1', 'files saved while the drive was missing were copied too');
  assert.deepEqual(body.pool.devices.map((d: any) => d.path), ['/dev/sda', '/dev/sdd']);
  assert.equal(disk(body, 'sdd').role, 'storage');

  // The old drive comes back still labelled as storage: it has old files, not a place in the pool.
  helper.reconnect('sdb');
  ({ body } = await api.get('/api/storage'));
  assert.equal(disk(body, 'sdb').role, 'hasData');
  assert.equal((await api.post('/api/storage/disks', { device: '/dev/sdb' })).body.error, 'confirm_erase');
  const reuse = await api.job(await api.post('/api/storage/disks', { device: '/dev/sdb', confirmErase: 'ERASE' }));
  assert.equal(reuse.status, 'succeeded', reuse.error);
  ({ body } = await api.get('/api/storage'));
  assert.deepEqual(body.pool.devices.map((d: any) => d.path), ['/dev/sda', '/dev/sdd', '/dev/sdb']);
});

test('if storage is too busy to open again, adding and removing drives wait for a restart', async () => {
  const { api, helper } = await server('degraded');
  await api.get('/api/storage');
  helper.storageBusy = true;
  const job = await api.job(await api.post('/api/storage/replace', { devid: 2, device: '/dev/sdd' }));
  assert.equal(job.status, 'succeeded', job.error);
  assert.match(job.message, /Restart the server before adding or removing drives/);

  const { body } = await api.get('/api/storage');
  assert.equal(body.pool.restartNeeded, true);
  const removal = await api.del('/api/storage/devices/2');
  assert.equal(removal.body.error, 'restart_needed');
  assert.equal((await api.post('/api/storage/disks', { device: '/dev/sdc', confirmErase: 'ERASE' })).body.error, 'restart_needed');
});

test('a failing drive is reported, and can be swapped for a big enough one', async () => {
  const { api } = await server('failing');

  let { body } = await api.get('/api/storage');
  const sdb = disk(body, 'sdb');
  assert.equal(sdb.health.status, 'failing');
  assert.match(sdb.health.reasons.join(' '), /can no longer be read/);
  assert.match(sdb.health.reasons.join(' '), /HornbillOS repaired it from the copy/);
  assert.equal(disk(body, 'sda').health.status, 'good');
  assert.equal(disk(body, 'sdc').health.status, 'unknown', 'a USB drive without SMART');

  // sdc (2 TB, with old files) is too small to stand in for a 4 TB drive.
  assert.equal((await api.post('/api/storage/replace', { devid: 2, device: '/dev/sdc' })).body.error, 'confirm_erase');
  const small = await api.post('/api/storage/replace', { devid: 2, device: '/dev/sdc', confirmErase: 'ERASE' });
  assert.equal(small.body.error, 'too_small');
  assert.match(small.body.message, /at least 4\.0 TB/);
  assert.equal((await api.post('/api/storage/replace', { devid: 1, device: '/dev/sdb' })).body.error, 'in_use');
  assert.equal((await api.post('/api/storage/replace', { devid: 7, device: '/dev/sdd' })).status, 404);

  const job = await api.job(await api.post('/api/storage/replace', { devid: 2, device: '/dev/sdd' }));
  assert.equal(job.status, 'succeeded', job.error);
  ({ body } = await api.get('/api/storage?refresh=1'));
  assert.deepEqual(body.pool.devices.map((d: any) => d.path), ['/dev/sda', '/dev/sdd']);
  assert.equal(disk(body, 'sdb').role, 'empty', 'the old drive is free again');
  assert.equal(disk(body, 'sdd').health.status, 'good');
});

test('a mirror can drop to one drive, after giving up its copies; the last drive stays', async () => {
  const { api } = await server('failing');
  const job = await api.job(await api.del('/api/storage/devices/2'));
  assert.equal(job.status, 'succeeded', job.error);
  assert.match(job.message, /without a copy/);

  const { body } = await api.get('/api/storage');
  assert.deepEqual(body.pool.devices.map((d: any) => d.path), ['/dev/sda']);
  assert.equal(body.pool.dataProfile, 'single');
  assert.equal(body.pool.metadataProfile, 'dup');
  assert.equal((await api.del('/api/storage/devices/1')).body.error, 'last_drive');
});

test('with three drives, one can go and the other two stay a mirror', async () => {
  const { api } = await server('failing');
  assert.equal((await api.job(await api.post('/api/storage/disks', { device: '/dev/sdd' }))).status, 'succeeded');
  const job = await api.job(await api.del('/api/storage/devices/2'));
  assert.equal(job.status, 'succeeded', job.error);
  const { body } = await api.get('/api/storage');
  assert.deepEqual(body.pool.devices.map((d: any) => d.path), ['/dev/sda', '/dev/sdd']);
  assert.equal(body.pool.dataProfile, 'raid1');
});

test('one change at a time, and a storage check can be started', async () => {
  const { api, helper } = await server('failing');
  (helper as { speed: number }).speed = 1; // keep the replacement running for a while
  const started = await api.post('/api/storage/replace', { devid: 2, device: '/dev/sdd' });
  assert.equal(started.status, 202);
  assert.equal((await api.del('/api/storage/devices/2')).body.error, 'busy');
  assert.equal((await api.post('/api/storage/mirror')).body.error, 'busy');

  assert.equal((await api.post('/api/storage/scrub')).status, 204);
  assert.equal((await api.post('/api/storage/scrub')).body.error, 'busy');
  const { body } = await api.get('/api/storage');
  assert.equal(body.pool.scrub.running, true);

  // Let the replacement finish before the server stops.
  while (!helper.pool!.replace) await new Promise((r) => setTimeout(r, 20));
  helper.pool!.replace.durationMs = 1;
  assert.equal((await api.job(started)).status, 'succeeded');
});
