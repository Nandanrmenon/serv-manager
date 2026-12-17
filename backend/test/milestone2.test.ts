import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../src/config.ts';
import { MockHelper } from '../src/helper/mock.ts';
import { buildServer } from '../src/server.ts';
import { MockSystem } from '../src/system/mock.ts';

process.env.HORNBILL_LOG_LEVEL = 'silent';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

/** A fresh server with an administrator "alex", signed in. */
async function server() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hornbill-m2-'));
  const helper = new MockHelper({ speed: 0 });
  const { app } = await buildServer(
    { ...loadConfig(), system: 'mock', dataDir, uiDir: '' },
    { helper, system: new MockSystem(helper), jobPollMs: 5 },
  );
  cleanup.push(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const res = await app.inject({
    method: 'POST',
    url: '/api/setup/admin',
    payload: { username: 'alex', displayName: 'Alex Morgan', password: 'alex-password' },
  });
  assert.equal(res.statusCode, 201);
  return { app, helper, admin: client(app, res.json().token as string) };
}

function client(app: FastifyInstance, token: string) {
  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const res = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
    return { status: res.statusCode, body: res.body ? (res.json() as any) : null };
  };
  return {
    get: (url: string) => call('GET', url),
    post: (url: string, body: object = {}) => call('POST', url, body),
    put: (url: string, body: object) => call('PUT', url, body),
    patch: (url: string, body: object) => call('PATCH', url, body),
    del: (url: string, body: object) => call('DELETE', url, body),
  };
}

async function signIn(app: FastifyInstance, username: string, password: string) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
  return { status: res.statusCode, body: res.json() as any };
}

async function waitForJob(api: ReturnType<typeof client>, id: string) {
  for (let i = 0; i < 500; i++) {
    const { body } = await api.get(`/api/jobs/${id}`);
    if (body.job.status !== 'running') return body.job;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('job did not finish');
}

async function setUpStorage(api: ReturnType<typeof client>, devices = ['/dev/sda', '/dev/sdb']) {
  const res = await api.post('/api/storage/setup', { devices });
  assert.equal(res.status, 202, JSON.stringify(res.body));
  const job = await waitForJob(api, res.body.job.id);
  assert.equal(job.status, 'succeeded', job.error);
}

test('storage setup: drives get roles, a mirror is made, default folders appear', async () => {
  const { admin } = await server();

  let { body } = await admin.get('/api/storage');
  assert.equal(body.pool.state, 'none');
  const roles = Object.fromEntries(body.disks.map((d: any) => [d.name, d.role]));
  assert.deepEqual(roles, { nvme0n1: 'system', sda: 'empty', sdb: 'empty', sdc: 'hasData', sdd: 'empty' });

  assert.equal((await admin.post('/api/storage/setup', { devices: ['/dev/nvme0n1'] })).body.error, 'system_disk');
  assert.equal((await admin.post('/api/storage/setup', { devices: ['/dev/sdc'] })).body.error, 'confirm_erase');

  ({ body } = await admin.get('/api/folders'));
  assert.equal(body.storageReady, false);
  assert.equal((await admin.post('/api/folders', { name: 'Music', access: [] })).body.error, 'no_storage');

  await setUpStorage(admin);
  ({ body } = await admin.get('/api/storage'));
  assert.equal(body.pool.state, 'ready');
  assert.equal(body.pool.dataProfile, 'raid1');
  assert.equal(body.disks.find((d: any) => d.name === 'sda').role, 'storage');

  ({ body } = await admin.get('/api/folders'));
  assert.equal(body.storageReady, true);
  assert.deepEqual(
    body.folders.map((f: any) => `${f.kind}:${f.name}`),
    ['shared:Backups', 'shared:Documents', 'shared:Media', 'shared:Photos', 'personal:alex'],
  );
  assert.ok(body.folders.every((f: any) => f.myAccess === 'edit'));

  assert.equal((await admin.post('/api/storage/setup', { devices: ['/dev/sdc'], confirmErase: 'ERASE' })).body.error, 'storage_exists');
});

test('one drive, then a second: storage becomes a mirror', async () => {
  const { admin } = await server();
  await setUpStorage(admin, ['/dev/sda']);
  assert.equal((await admin.get('/api/storage')).body.pool.dataProfile, 'single');

  assert.equal((await admin.post('/api/storage/disks', { device: '/dev/sdc' })).body.error, 'confirm_erase');
  const res = await admin.post('/api/storage/disks', { device: '/dev/sdc', confirmErase: 'ERASE' });
  assert.equal(res.status, 202);
  const job = await waitForJob(admin, res.body.job.id);
  assert.equal(job.status, 'succeeded', job.error);
  const { body } = await admin.get('/api/storage');
  assert.equal(body.pool.dataProfile, 'raid1');
  assert.equal(body.pool.devices.length, 2);
});

test('members only see and open what they are given', async () => {
  const { app, helper, admin } = await server();
  await setUpStorage(admin);
  const folders = (await admin.get('/api/folders')).body.folders;
  const photos = folders.find((f: any) => f.name === 'Photos');
  const backups = folders.find((f: any) => f.name === 'Backups');

  const created = await admin.post('/api/users', {
    username: 'asha',
    displayName: 'Asha',
    password: 'asha-password',
    isAdmin: false,
    access: [{ folderId: photos.id, level: 'view' }],
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(helper.groups.get(`hbf${photos.id}-view`), ['asha']);
  assert.ok(helper.users.has('asha'), 'Linux account created');

  const session = await signIn(app, 'asha', 'asha-password');
  assert.equal(session.status, 200);
  const asha = client(app, session.body.token);
  const seen = (await asha.get('/api/folders')).body.folders;
  assert.deepEqual(seen.map((f: any) => `${f.name}:${f.myAccess}`), ['Photos:view', 'asha:edit']);
  assert.deepEqual(seen[0].access, [{ userId: created.body.user.id, level: 'view' }], 'members do not see others\' access');

  for (const [method, url] of [['GET', '/api/users'], ['GET', '/api/storage'], ['GET', '/api/settings']] as const) {
    assert.equal((await asha.get(url)).status, 403, `${method} ${url}`);
  }
  assert.equal((await asha.get(`/api/folders/${backups.id}/size`)).status, 404, 'cannot even see Backups exists');

  // Access changes go straight to the folder's groups.
  const alexId = (await admin.get('/api/users')).body.users.find((u: any) => u.username === 'alex').id;
  await admin.patch(`/api/folders/${photos.id}`, {
    access: [{ userId: created.body.user.id, level: 'edit' }, { userId: alexId, level: 'edit' }],
  });
  assert.deepEqual(helper.groups.get(`hbf${photos.id}-edit`)?.sort(), ['alex', 'asha']);
  assert.deepEqual(helper.groups.get(`hbf${photos.id}-view`), []);
});

test('folders: create, rename, refuse bad names, delete only with the right name', async () => {
  const { admin } = await server();
  await setUpStorage(admin);

  for (const name of ['../etc', '.secret', 'Personal', 'photos']) {
    const res = await admin.post('/api/folders', { name, access: [] });
    assert.ok([400, 409].includes(res.status), `${name}: ${res.status}`);
  }

  const { body } = await admin.post('/api/folders', { name: 'Family Videos', access: [] });
  const id = body.folder.id;
  assert.equal(body.folder.path, '/srv/storage/Family Videos');

  const renamed = await admin.patch(`/api/folders/${id}`, { name: 'Home Videos' });
  assert.equal(renamed.body.folder.name, 'Home Videos');
  assert.equal(typeof (await admin.get(`/api/folders/${id}/size`)).body.bytes, 'number');

  assert.equal((await admin.del(`/api/folders/${id}`, { confirmName: 'home videos' })).body.error, 'confirm_mismatch');
  assert.equal((await admin.del(`/api/folders/${id}`, { confirmName: 'Home Videos' })).status, 204);
  assert.ok(!(await admin.get('/api/folders')).body.folders.some((f: any) => f.id === id));
});

test('users: last-admin protection, turning off, password reset, removal keeping files', async () => {
  const { app, helper, admin } = await server();
  await setUpStorage(admin);
  const alex = (await admin.get('/api/users')).body.users[0];

  assert.equal((await admin.patch(`/api/users/${alex.id}`, { isAdmin: false })).body.error, 'last_admin');
  assert.equal((await admin.del(`/api/users/${alex.id}`, { keepFiles: true })).status, 403, 'cannot remove yourself');
  assert.equal(
    (await admin.post('/api/users', { username: 'root', displayName: 'R', password: 'password123', isAdmin: false, access: [] })).status,
    400,
  );

  const ravi = (
    await admin.post('/api/users', { username: 'ravi', displayName: 'Ravi K', password: 'ravi-password', isAdmin: false, access: [] })
  ).body.user;
  assert.equal(
    (await admin.post('/api/users', { username: 'ravi', displayName: 'X', password: 'password123', isAdmin: false, access: [] })).status,
    409,
  );

  await admin.patch(`/api/users/${ravi.id}`, { disabled: true });
  assert.equal((await signIn(app, 'ravi', 'ravi-password')).status, 403);
  assert.equal(helper.users.get('ravi')?.enabled, false);
  await admin.patch(`/api/users/${ravi.id}`, { disabled: false });

  assert.equal((await admin.post(`/api/users/${ravi.id}/password`, { password: 'new-ravi-password' })).status, 204);
  assert.equal((await signIn(app, 'ravi', 'ravi-password')).status, 401);
  assert.equal((await signIn(app, 'ravi', 'new-ravi-password')).status, 200);

  const removed = await admin.del(`/api/users/${ravi.id}`, { keepFiles: true });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.keptAs, "Ravi K's files");
  assert.ok(!helper.users.has('ravi'));
  const kept = (await admin.get('/api/folders')).body.folders.find((f: any) => f.name === "Ravi K's files");
  assert.equal(kept.kind, 'shared');
  assert.deepEqual(kept.access, [{ userId: alex.id, level: 'edit' }]);

  const log = (await admin.get('/api/activity')).body.entries.map((e: any) => e.message);
  assert.ok(log.some((m: string) => m.includes('Removed Ravi K')));
  assert.ok(log.some((m: string) => m.startsWith('Set up storage')));
});

test('settings: server name and time zone, and finishing setup', async () => {
  const { admin } = await server();
  assert.equal((await admin.get('/api/auth/me')).body.setupComplete, false);

  assert.equal((await admin.put('/api/settings', { hostname: 'My NAS!' })).body.error, 'invalid_hostname');
  assert.equal((await admin.put('/api/settings', { timezone: 'Mars/Olympus' })).body.error, 'invalid_timezone');
  const { body } = await admin.put('/api/settings', { hostname: 'familynas', timezone: 'Asia/Kolkata' });
  assert.deepEqual(body.settings, { hostname: 'familynas', timezone: 'Asia/Kolkata' });

  assert.equal((await admin.post('/api/setup/complete')).status, 204);
  assert.equal((await admin.get('/api/auth/me')).body.setupComplete, true);
});

test('changing your own password signs out your other devices', async () => {
  const { app, admin } = await server();
  const other = client(app, (await signIn(app, 'alex', 'alex-password')).body.token);
  assert.equal((await admin.post('/api/auth/password', { currentPassword: 'wrong', newPassword: 'another-pass' })).body.error, 'wrong_password');
  assert.equal((await admin.post('/api/auth/password', { currentPassword: 'alex-password', newPassword: 'another-pass' })).status, 204);
  assert.equal((await admin.get('/api/auth/me')).status, 200, 'this device stays signed in');
  assert.equal((await other.get('/api/auth/me')).status, 401, 'other devices are signed out');
});

test('storage setup interrupted while creating folders is finished later', async () => {
  const { admin, helper } = await server();
  // The helper fails part-way through the default folders (as if it restarted).
  const call = helper.call.bind(helper);
  let creates = 0;
  helper.call = (async (action: string, params?: unknown, timeoutMs?: number) => {
    if (action === 'folders.create' && ++creates === 2) throw new Error('helper went away');
    return call(action, params as never, timeoutMs);
  }) as typeof helper.call;

  const res = await admin.post('/api/storage/setup', { devices: ['/dev/sda', '/dev/sdb'] });
  const failed = await waitForJob(admin, res.body.job.id);
  assert.equal(failed.status, 'failed');

  // Opening the storage page notices and finishes the job.
  const { body } = await admin.get('/api/storage');
  assert.equal(body.pool.state, 'ready');
  assert.ok(body.job, 'a job to finish setup was started');
  assert.equal((await waitForJob(admin, body.job.id)).status, 'succeeded');

  const folders = (await admin.get('/api/folders')).body.folders.map((f: any) => f.name).sort();
  assert.deepEqual(folders, ['Backups', 'Documents', 'Media', 'Photos', 'alex']);
  // Done: no further jobs.
  assert.equal((await admin.get('/api/storage')).body.job, null);
});

test('storage can use all the space of two drives instead of mirroring', async () => {
  const { admin } = await server();
  const res = await admin.post('/api/storage/setup', { devices: ['/dev/sda', '/dev/sdb'], layout: 'all' });
  assert.equal(res.status, 202);
  assert.equal((await waitForJob(admin, res.body.job.id)).status, 'succeeded');
  const { body } = await admin.get('/api/storage');
  assert.equal(body.pool.dataProfile, 'single');
  // Two 4 TB drives: about 8 TB, not 4.
  assert.ok(body.pool.total > 7e12, String(body.pool.total));

  assert.equal((await admin.post('/api/storage/setup', { devices: ['/dev/sda'], layout: 'raid0' })).status, 400);
});
