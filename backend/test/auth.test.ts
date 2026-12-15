import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { hashPassword, verifyPassword } from '../src/auth/passwords.ts';
import { loadConfig } from '../src/config.ts';
import { MockHelper } from '../src/helper/mock.ts';
import { buildServer } from '../src/server.ts';
import { MockSystem } from '../src/system/mock.ts';

test('password hashes verify only the right password', async () => {
  const hash = await hashPassword('correct horse');
  assert.match(hash, /^scrypt\$/);
  assert.equal(await verifyPassword('correct horse', hash), true);
  assert.equal(await verifyPassword('wrong horse', hash), false);
  assert.equal(await verifyPassword('anything', 'not-a-hash'), false);
});

let app: FastifyInstance;
let dataDir: string;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hornbill-test-'));
  process.env.HORNBILL_SYSTEM = 'mock';
  process.env.HORNBILL_LOG_LEVEL = 'silent';
  const helper = new MockHelper({ speed: 0 });
  ({ app } = await buildServer({ ...loadConfig(), dataDir, uiDir: '' }, { helper, system: new MockSystem(helper) }));
});

after(async () => {
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('first-run setup, sign-in and protected routes', async () => {
  let res = await app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(res.json().setupRequired, true);

  res = await app.inject({ method: 'GET', url: '/api/system/info' });
  assert.equal(res.statusCode, 401, 'system routes need a session');

  res = await app.inject({
    method: 'POST',
    url: '/api/setup/admin',
    payload: { username: 'root', displayName: 'X', password: 'longenough' },
  });
  assert.equal(res.statusCode, 400, 'reserved usernames are refused');

  res = await app.inject({
    method: 'POST',
    url: '/api/setup/admin',
    payload: { username: 'alex', displayName: 'Alex', password: 'longenough' },
  });
  assert.equal(res.statusCode, 201);
  const setupToken = res.json().token as string;

  res = await app.inject({
    method: 'POST',
    url: '/api/setup/admin',
    payload: { username: 'eve', displayName: 'Eve', password: 'longenough' },
  });
  assert.equal(res.statusCode, 409, 'setup only works once');

  res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'alex', password: 'nope' } });
  assert.equal(res.statusCode, 401);

  res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ALEX', password: 'longenough' } });
  assert.equal(res.statusCode, 200, 'usernames are case-insensitive at sign-in');
  const token = res.json().token as string;
  assert.notEqual(token, setupToken);

  const auth = { authorization: `Bearer ${token}` };
  res = await app.inject({ method: 'GET', url: '/api/storage', headers: auth });
  assert.equal(res.statusCode, 200);
  assert.ok(res.json().disks.length > 0);

  res = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: auth });
  assert.equal(res.statusCode, 204);
  res = await app.inject({ method: 'GET', url: '/api/auth/me', headers: auth });
  assert.equal(res.statusCode, 401, 'token is revoked after sign-out');
});
