import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { MockHelper, type MockScenario } from '../src/helper/mock.ts';
import { buildServer } from '../src/server.ts';
import { MockSystem } from '../src/system/mock.ts';

process.env.HORNBILL_LOG_LEVEL = 'silent';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function server({ scenario, storage = !scenario }: { scenario?: MockScenario; storage?: boolean } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hornbill-m8-'));
  const helper = new MockHelper({ speed: 0, scenario });
  const { app, ctx } = await buildServer(
    { ...loadConfig(), system: 'mock', dataDir, uiDir: '', port: 8080 },
    {
      helper,
      system: new MockSystem(helper),
      jobPollMs: 2,
      sharingDelayMs: 0,
      appTiming: { settleMs: 0, pollMs: 1, healthTimeoutMs: 30 },
    },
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
  const api = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
    const res = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
    return { status: res.statusCode, body: res.body ? (res.json() as any) : null };
  };
  const finish = async (res: { status: number; body: any }) => {
    assert.equal(res.status, 202, JSON.stringify(res.body));
    for (let i = 0; i < 1000; i++) {
      const { body } = await api('GET', `/api/jobs/${res.body.job.id}`);
      if (body.job.status !== 'running') return body.job;
      await new Promise((r) => setTimeout(r, 2));
    }
    throw new Error('job did not finish');
  };
  if (storage) await finish(await api('POST', '/api/storage/setup', { devices: ['/dev/sda', '/dev/sdb'] }));
  const active = async () => (await api('GET', '/api/alerts')).body.active as any[];
  return { api, app, ctx, helper, finish, active };
}

/** A stand-in ntfy server that remembers what it was sent. */
async function fakeNtfy() {
  const received: any[] = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      received.push({ auth: req.headers.authorization ?? null, ...JSON.parse(body) });
      res.end('{}');
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  cleanup.push(() => new Promise((r) => srv.close(() => r())));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, received };
}

const settle = () => new Promise((r) => setTimeout(r, 50));

test('a failing drive and a missing mirror drive raise critical alerts', async () => {
  const failing = await server({ scenario: 'failing' });
  await failing.ctx.monitor.checkAll();
  const drive = (await failing.active()).find((a) => a.key.startsWith('storage.drive:'));
  assert.ok(drive, 'failing drive alert');
  assert.equal(drive.level, 'critical');
  assert.match(drive.title, /is failing$/);
  assert.equal(drive.tool, 'storage');

  const degraded = await server({ scenario: 'degraded' });
  await degraded.ctx.monitor.checkAll();
  await degraded.ctx.monitor.checkAll();
  const missing = (await degraded.active()).find((a) => a.key === 'storage.missing');
  assert.ok(missing, 'missing drive alert');
  assert.equal(missing.level, 'critical');
});

test('alerts clear when the problem goes away, and come back when it gets worse', async () => {
  const { api, ctx, active } = await server();
  const warn = { key: 'storage.space', level: 'warning' as const, title: 'Storage is getting full', message: '91% is used.' };
  assert.equal(ctx.alerts.raise(warn), true, 'new');
  assert.equal(ctx.alerts.raise(warn), false, 'the same again is not news');

  const [alert] = (await active()).filter((a) => a.key === 'storage.space');
  assert.equal((await api('POST', `/api/alerts/${alert.id}/dismiss`)).status, 204);
  assert.equal((await active()).find((a) => a.key === 'storage.space').dismissed, true);
  ctx.alerts.raise({ ...warn, message: '92% is used.' });
  assert.equal((await active()).find((a) => a.key === 'storage.space').dismissed, true, 'small changes stay dismissed');
  assert.equal(ctx.alerts.raise({ ...warn, level: 'critical', title: 'Storage is almost full' }), true, 'worse');
  assert.equal((await active()).find((a) => a.key === 'storage.space').dismissed, false, 'worse shows again');

  ctx.alerts.sync('storage.', []);
  assert.equal((await active()).some((a) => a.key === 'storage.space'), false);
  const { body } = await api('GET', '/api/alerts');
  assert.equal(body.recent[0].key, 'storage.space');
  assert.ok(body.recent[0].resolvedAt);
});

test('an app that stops by itself raises an alert; one stopped on purpose does not', async () => {
  const { api, ctx, helper, finish, active } = await server();
  await finish(await api('POST', '/api/apps/jellyfin/install', {}));
  await finish(await api('POST', '/api/apps/navidrome/install', {}));

  await api('POST', '/api/apps/navidrome/stop');
  await helper.call('apps.stop', { id: 'jellyfin' }); // as if it crashed
  await ctx.monitor.checkAll();
  assert.equal((await active()).some((a) => a.key === 'apps.app:jellyfin'), false, 'not on the first sighting');
  await ctx.monitor.checkAll();
  const alerts = await active();
  assert.equal(alerts.find((a) => a.key === 'apps.app:jellyfin')?.title, 'Jellyfin stopped');
  assert.equal(alerts.some((a) => a.key === 'apps.app:navidrome'), false, 'stopped by an administrator');

  await api('POST', '/api/apps/jellyfin/start');
  await ctx.monitor.checkAll();
  assert.equal((await active()).some((a) => a.key === 'apps.app:jellyfin'), false, 'cleared once running');
});

test('new alerts go to ntfy when they are serious enough; tokens are never sent back', async () => {
  const { api, ctx } = await server();
  const ntfy = await fakeNtfy();
  const put = await api('PUT', '/api/alerts/channels', {
    minLevel: 'warning',
    email: null,
    ntfy: { server: ntfy.url, topic: 'my-server', token: 'tk_secret' },
  });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(put.body.channels.ntfy.hasToken, true);
  assert.equal(JSON.stringify(put.body).includes('tk_secret'), false);

  ctx.alerts.raise({ key: 'apps.updates', level: 'info', title: 'An app update is available', message: 'x' });
  ctx.alerts.raise({ key: 'storage.missing', level: 'critical', title: 'A storage drive is missing', message: 'y' });
  await settle();
  assert.equal(ntfy.received.length, 1, 'info stays in the tray');
  assert.equal(ntfy.received[0].topic, 'my-server');
  assert.equal(ntfy.received[0].priority, 5);
  assert.equal(ntfy.received[0].title, 'A storage drive is missing');
  assert.equal(ntfy.received[0].auth, 'Bearer tk_secret');

  // Saving again without the token keeps it.
  await api('PUT', '/api/alerts/channels', { minLevel: 'info', email: null, ntfy: { server: ntfy.url, topic: 'my-server' } });
  assert.equal((await api('POST', '/api/alerts/test', { channel: 'ntfy' })).status, 204);
  assert.equal(ntfy.received.at(-1).auth, 'Bearer tk_secret');
  assert.equal(ntfy.received.at(-1).title, 'HornbillOS test alert');
});

test('email settings are checked, and a test says plainly what went wrong', async () => {
  const { api } = await server();
  const email = { host: 'smtp.example.com', port: 25, security: 'none', username: 'me', password: 'pw', from: '', to: 'me@example.com' };
  const res = await api('PUT', '/api/alerts/channels', { minLevel: 'warning', email, ntfy: null });
  assert.equal(res.status, 400, 'a password without encryption');
  assert.equal((await api('PUT', '/api/alerts/channels', { minLevel: 'warning', email: { ...email, host: 'bad host;' }, ntfy: null })).status, 400);

  // Nothing listens on this port: the test fails with a sentence, not a crash.
  const ok = await api('PUT', '/api/alerts/channels', {
    minLevel: 'warning',
    email: { ...email, host: '127.0.0.1', port: 1, security: 'starttls' },
    ntfy: null,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.channels.email.hasPassword, true);
  const test = await api('POST', '/api/alerts/test', { channel: 'email' });
  assert.equal(test.status, 400);
  assert.match(test.body.message, /^Could not send the email: /);
});

test('alerts are for administrators only', async () => {
  const { api, app } = await server();
  await api('POST', '/api/users', { username: 'sam', displayName: 'Sam', password: 'sam-password', isAdmin: false, access: [] });
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'sam', password: 'sam-password' } });
  const headers = { authorization: `Bearer ${login.json().token}` };
  for (const url of ['/api/alerts', '/api/alerts/channels', '/api/updates']) {
    assert.equal((await app.inject({ method: 'GET', url, headers })).statusCode, 403, url);
  }
});
