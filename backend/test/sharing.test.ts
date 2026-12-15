import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { MockHelper } from '../src/helper/mock.ts';
import { buildServer } from '../src/server.ts';
import { MockSystem } from '../src/system/mock.ts';

process.env.HORNBILL_LOG_LEVEL = 'silent';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

/** A server with storage set up, an admin (alex) and a member (sam). */
async function server() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hornbill-m3-'));
  const helper = new MockHelper({ speed: 0 });
  const { app, ctx } = await buildServer(
    { ...loadConfig(), system: 'mock', dataDir, uiDir: '' },
    { helper, system: new MockSystem(helper), jobPollMs: 5, sharingDelayMs: 0 },
  );
  cleanup.push(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const call = (token: string) => async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const res = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
    return { status: res.statusCode, body: res.body ? (res.json() as any) : null };
  };
  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup/admin',
    payload: { username: 'alex', displayName: 'Alex Morgan', password: 'alex-password' },
  });
  const admin = call(setup.json().token);
  const job = (await admin('POST', '/api/storage/setup', { devices: ['/dev/sda', '/dev/sdb'] })).body.job;
  for (let i = 0; i < 500; i++) {
    const { body } = await admin('GET', `/api/jobs/${job.id}`);
    if (body.job.status !== 'running') break;
    await new Promise((r) => setTimeout(r, 5));
  }
  await admin('POST', '/api/users', {
    username: 'sam', displayName: 'Sam Morgan', password: 'sam-password', isAdmin: false, access: [],
  });
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'sam', password: 'sam-password' } });
  await ctx.sharing.idle();
  return { helper, ctx, admin, member: call(login.json().token) };
}

const folderId = async (admin: Awaited<ReturnType<typeof server>>['admin'], name: string) =>
  (await admin('GET', '/api/folders')).body.folders.find((f: any) => f.name === name).id as number;

test('after storage setup the folders are shared, Backups for Time Machine', async () => {
  const { helper } = await server();
  assert.equal(helper.sharing?.running, true);
  assert.equal(helper.sharing?.hostname, 'hornbill');
  assert.equal(helper.sharing?.personal, true);
  assert.deepEqual(
    helper.sharing?.shares.map((s) => [s.name, s.timeMachine, s.guest]),
    [['Backups', true, false], ['Documents', false, false], ['Media', false, false], ['Photos', false, false]],
  );
});

test('folder changes update the shares', async () => {
  const { helper, ctx, admin } = await server();
  const media = await folderId(admin, 'Media');

  let res = await admin('PATCH', `/api/folders/${media}`, { name: 'Movies', guest: true });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.folder.guest, true);
  await ctx.sharing.idle();
  assert.deepEqual(helper.sharing?.shares.find((s) => s.id === media), { id: media, name: 'Movies', guest: true, timeMachine: false });
  assert.ok(helper.groups.get(`hbf${media}-view`)?.includes('hornbill-guest'), 'guests read through the view group');

  res = await admin('PATCH', `/api/folders/${media}`, { network: false });
  assert.equal(res.body.folder.network, false);
  await ctx.sharing.idle();
  assert.ok(!helper.sharing?.shares.some((s) => s.id === media));

  await admin('POST', '/api/folders', { name: 'Recipes', access: [] });
  await ctx.sharing.idle();
  assert.ok(helper.sharing?.shares.some((s) => s.name === 'Recipes'));

  const personal = (await admin('GET', '/api/folders')).body.folders.find((f: any) => f.kind === 'personal');
  assert.equal((await admin('PATCH', `/api/folders/${personal.id}`, { guest: true })).status, 403);
});

test('names Windows cannot use for a share are refused', async () => {
  const { admin } = await server();
  for (const name of ['Mine, yours', 'A+B', 'My files', 'Recently deleted']) {
    const res = await admin('POST', '/api/folders', { name, access: [] });
    assert.equal(res.status, 400, name);
  }
});

test('sharing can be switched off and on; the server name follows renames', async () => {
  const { helper, ctx, admin } = await server();
  let res = await admin('PUT', '/api/sharing', { enabled: false });
  assert.equal(res.status, 200);
  assert.equal(res.body.sharing.enabled, false);
  assert.equal(res.body.sharing.running, false);
  assert.deepEqual(res.body.sharing.connections, []);

  res = await admin('PUT', '/api/sharing', { enabled: true });
  assert.equal(res.body.sharing.running, true);
  assert.ok(res.body.sharing.connections.length > 0);
  assert.deepEqual(res.body.sharing.addresses, ['192.168.1.20']);

  await admin('PUT', '/api/settings', { hostname: 'familynas' });
  await ctx.sharing.idle();
  assert.equal(helper.sharing?.hostname, 'familynas');

  const activity = (await admin('GET', '/api/activity')).body.entries.map((e: any) => e.message);
  assert.ok(activity.includes('Turned off network sharing'));
});

test('members can see how to connect, but not who is connected', async () => {
  const { member } = await server();
  const res = await member('GET', '/api/sharing/connect');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.connect, { enabled: true, hostname: 'hornbill', addresses: ['192.168.1.20'] });
  assert.equal((await member('GET', '/api/sharing')).status, 403);
  assert.equal((await member('PUT', '/api/sharing', { enabled: false })).status, 403);
});

test('a failed update is reported, and cleared by the next good one', async () => {
  const { helper, ctx, admin } = await server();
  const call = helper.call.bind(helper);
  let broken = true;
  helper.call = (async (action: string, params?: any, timeoutMs?: number) => {
    if (action === 'sharing.apply' && broken) throw new Error('testparm said no');
    return call(action, params, timeoutMs);
  }) as typeof helper.call;

  ctx.sharing.schedule();
  await ctx.sharing.idle();
  let { body } = await admin('GET', '/api/sharing');
  assert.match(body.sharing.problem, /testparm said no/);

  broken = false;
  ctx.sharing.schedule();
  await ctx.sharing.idle();
  ({ body } = await admin('GET', '/api/sharing'));
  assert.equal(body.sharing.problem, null);
});
