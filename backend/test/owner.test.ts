import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { HelperError, type Helper } from '../src/helper/client.ts';
import { MockHelper } from '../src/helper/mock.ts';
import { buildServer } from '../src/server.ts';
import { MockSystem } from '../src/system/mock.ts';

process.env.HORNBILL_LOG_LEVEL = 'silent';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function server(helper = new MockHelper({ speed: 0 })) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hornbill-owner-'));
  const { app } = await buildServer(
    { ...loadConfig(), system: 'mock', dataDir, uiDir: '' },
    { helper: helper as Helper, system: new MockSystem(helper), jobPollMs: 5, sharingDelayMs: 0 },
  );
  cleanup.push(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const call = (token: string) => async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const res = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
    return { status: res.statusCode, body: res.body ? (res.json() as any) : null };
  };
  const setup = (username = 'alex') =>
    app.inject({ method: 'POST', url: '/api/setup/admin', payload: { username, displayName: 'Alex Morgan', password: 'alex-password' } });
  return { app, helper, call, setup };
}

test('the first administrator also becomes the server owner', async () => {
  const { helper, call, setup } = await server();
  const res = await setup();
  assert.equal(res.statusCode, 201);
  assert.equal(helper.owner, 'alex');
  const admin = call(res.json().token);
  const users = (await admin('GET', '/api/users')).body.users;
  assert.equal(users[0].owner, true);

  // A second administrator is not an owner.
  const sam = await admin('POST', '/api/users', {
    username: 'sam', displayName: 'Sam', password: 'sam-password', isAdmin: true, access: [],
  });
  assert.equal(sam.body.user?.owner ?? sam.body.owner ?? false, false);
  assert.equal(helper.owner, 'alex');
});

test('the owner\'s server login password follows their HornbillOS password', async () => {
  const { helper, call, setup } = await server();
  const admin = call((await setup()).json().token);
  let res = await admin('POST', '/api/auth/password', { currentPassword: 'alex-password', newPassword: 'better-password' });
  assert.equal(res.status, 204, JSON.stringify(res.body));
  assert.equal(helper.loginPasswordChanges, 1);

  await admin('POST', '/api/users', { username: 'sam', displayName: 'Sam', password: 'sam-password', isAdmin: true, access: [] });
  const samId = (await admin('GET', '/api/users')).body.users.find((u: any) => u.username === 'sam').id;
  res = await admin('POST', `/api/users/${samId}/password`, { password: 'sams-new-password' });
  assert.ok(res.status < 300);
  assert.equal(helper.loginPasswordChanges, 1, 'other people have no server login');
});

test('the owner cannot be removed, turned off or demoted, even by another administrator', async () => {
  const { app, call, setup } = await server();
  const alex = call((await setup()).json().token);
  await alex('POST', '/api/users', { username: 'sam', displayName: 'Sam', password: 'sam-password', isAdmin: true, access: [] });
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'sam', password: 'sam-password' } });
  const sam = call(login.json().token);
  const alexId = (await sam('GET', '/api/users')).body.users.find((u: any) => u.username === 'alex').id;

  assert.equal((await sam('DELETE', `/api/users/${alexId}`, { keepFiles: true })).status, 403);
  assert.equal((await sam('PATCH', `/api/users/${alexId}`, { disabled: true })).status, 403);
  assert.equal((await sam('PATCH', `/api/users/${alexId}`, { isAdmin: false })).status, 403);
  assert.equal((await sam('PATCH', `/api/users/${alexId}`, { displayName: 'Alex M' })).status, 200);
});

test('if the server login cannot be made, nothing is half set up', async () => {
  const helper = new MockHelper({ speed: 0 });
  const original = helper.call.bind(helper);
  let fail = true;
  helper.call = (async (action: string, params?: Record<string, unknown>) => {
    if (action === 'users.makeOwner' && fail) throw new HelperError('usermod failed', 'command_failed');
    return original(action, params);
  }) as typeof helper.call;
  const { app, setup } = await server(helper);

  assert.equal((await setup()).statusCode, 500);
  const health = await app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(health.json().setupRequired, true, 'the first-account screen comes back');
  assert.equal(helper.users.has('alex'), false);

  fail = false;
  assert.equal((await setup()).statusCode, 201, 'and can be tried again');
});
