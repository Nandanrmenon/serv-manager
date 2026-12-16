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

/** A server with an admin (alex), a member (sam) and, unless asked otherwise, storage. */
async function server({ storage = true } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hornbill-m4-'));
  const helper = new MockHelper({ speed: 0 });
  const { app, ctx } = await buildServer(
    { ...loadConfig(), system: 'mock', dataDir, uiDir: '', port: 8080 },
    {
      helper,
      system: new MockSystem(helper),
      jobPollMs: 5,
      sharingDelayMs: 0,
      appTiming: { settleMs: 0, pollMs: 1, healthTimeoutMs: 30 },
    },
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

  /** Waits for a job and returns it finished. */
  const finish = async (res: { status: number; body: any }) => {
    assert.equal(res.status, 202, JSON.stringify(res.body));
    for (let i = 0; i < 1000; i++) {
      const { body } = await admin('GET', `/api/jobs/${res.body.job.id}`);
      if (body.job.status !== 'running') return body.job;
      await new Promise((r) => setTimeout(r, 2));
    }
    throw new Error('job did not finish');
  };

  if (storage) await finish(await admin('POST', '/api/storage/setup', { devices: ['/dev/sda', '/dev/sdb'] }));
  await admin('POST', '/api/users', {
    username: 'sam', displayName: 'Sam Morgan', password: 'sam-password', isAdmin: false, access: [],
  });
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'sam', password: 'sam-password' } });
  const find = async (id: string) => (await admin('GET', '/api/apps')).body.apps.find((a: any) => a.id === id);
  return { helper, ctx, admin, member: call(login.json().token), finish, find };
}

test('the App Store lists the catalog; only administrators see it', async () => {
  const { admin, member } = await server();
  const { status, body } = await admin('GET', '/api/apps');
  assert.equal(status, 200);
  assert.equal(body.storageReady, true);
  const jellyfin = body.apps.find((a: any) => a.id === 'jellyfin');
  assert.equal(jellyfin.version, '12.4');
  assert.equal(jellyfin.installed, null);
  assert.ok(body.apps.some((a: any) => a.type === 'apt'));
  assert.equal((await member('GET', '/api/apps')).status, 403);
});

test('installing an app with its suggested settings', async () => {
  const { admin, finish, find } = await server();
  const job = await finish(await admin('POST', '/api/apps/jellyfin/install', {}));
  assert.equal(job.status, 'succeeded', job.error);

  const app = await find('jellyfin');
  assert.equal(app.installed.status, 'ready');
  assert.equal(app.installed.run, 'running');
  assert.equal(app.installed.version, '12.4');
  assert.equal(app.installed.webPort, 8096);
  assert.equal(app.installed.folders.media.name, 'Media');
  assert.equal(app.installed.updateAvailable, false);
  assert.equal((await admin('POST', '/api/apps/jellyfin/install', {})).status, 409, 'not twice');
});

test('ports are checked against HornbillOS and the other apps', async () => {
  const { admin, finish } = await server();
  await finish(await admin('POST', '/api/apps/jellyfin/install', {}));
  const install = (id: string, settings: object) => admin('POST', `/api/apps/${id}/install`, { settings });

  let res = await install('navidrome', { port: 8096 });
  assert.equal(res.status, 409);
  assert.match(res.body.message, /Jellyfin/);
  assert.equal((await install('navidrome', { port: 8080 })).status, 400, 'the panel port');
  assert.equal((await install('navidrome', { port: 445 })).status, 400, 'below 1024');
  assert.equal((await install('navidrome', { nope: 5000 })).status, 400, 'unknown setting');
  assert.equal((await install('navidrome', { music: 99999 })).status, 400, 'no such folder');
  res = await install('navidrome', { port: 4600 });
  assert.equal((await finish(res)).status, 'succeeded');
});

test('Docker apps need storage; apt apps do not', async () => {
  const { admin, finish } = await server({ storage: false });
  const res = await admin('POST', '/api/apps/uptime-kuma/install', {});
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'no_storage');
  assert.equal((await finish(await admin('POST', '/api/apps/cockpit/install', {}))).status, 'succeeded');
});

test('a folder an app uses cannot be deleted; renaming it moves the app along', async () => {
  const { admin, finish, find, ctx } = await server();
  await finish(await admin('POST', '/api/apps/jellyfin/install', {}));
  const media = (await find('jellyfin')).installed.folders.media.id;

  const del = await admin('DELETE', `/api/folders/${media}`, { confirmName: 'Media' });
  assert.equal(del.status, 409);
  assert.match(del.body.message, /Jellyfin uses this folder/);

  const calls: string[] = [];
  const original = ctx.helper.call.bind(ctx.helper);
  ctx.helper.call = (async (action: string, params?: Record<string, unknown>) => {
    calls.push(`${action} ${JSON.stringify(params)}`);
    return original(action, params);
  }) as typeof ctx.helper.call;
  assert.equal((await admin('PATCH', `/api/folders/${media}`, { name: 'Films' })).status, 200);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some((c) => c.startsWith('apps.configure') && c.includes('"Films"') && c.includes('"update":false')));
  assert.equal((await find('jellyfin')).installed.folders.media.name, 'Films');
});

test('changing settings keeps the installed version', async () => {
  const { admin, finish, find, helper } = await server();
  await finish(await admin('POST', '/api/apps/jellyfin/install', {}));
  helper.apps.get('jellyfin')!.version = '12.3'; // as if installed by an older HornbillOS
  const job = await finish(await admin('PUT', '/api/apps/jellyfin/settings', { settings: { port: 8097 } }));
  assert.equal(job.status, 'succeeded', job.error);
  const app = await find('jellyfin');
  assert.equal(app.installed.webPort, 8097);
  assert.equal(app.installed.version, '12.3');
  assert.equal(app.installed.updateAvailable, true);
});

test('updates happen only when asked, and can be undone', async () => {
  const { admin, finish, find, helper } = await server();
  await finish(await admin('POST', '/api/apps/jellyfin/install', {}));
  assert.equal((await admin('POST', '/api/apps/jellyfin/update')).status, 409, 'already up to date');

  helper.apps.get('jellyfin')!.version = '12.3';
  let job = await finish(await admin('POST', '/api/apps/jellyfin/update'));
  assert.equal(job.status, 'succeeded', job.error);
  let app = await find('jellyfin');
  assert.deepEqual([app.installed.version, app.installed.updateAvailable, app.installed.canUndo], ['12.4', false, true]);

  job = await finish(await admin('POST', '/api/apps/jellyfin/undo-update'));
  assert.equal(job.status, 'succeeded', job.error);
  app = await find('jellyfin');
  assert.deepEqual([app.installed.version, app.installed.run, app.installed.canUndo], ['12.3', 'running', false]);
});

test('an update that does not start is put back automatically', async () => {
  const { admin, finish, find, helper } = await server();
  await finish(await admin('POST', '/api/apps/jellyfin/install', {}));
  helper.apps.get('jellyfin')!.version = '12.3';
  helper.brokenVersions.add('jellyfin@12.4');

  const job = await finish(await admin('POST', '/api/apps/jellyfin/update'));
  assert.equal(job.status, 'failed');
  assert.match(job.error, /12\.4 did not start/);
  assert.match(job.error, /12\.3 was put back/);
  const app = await find('jellyfin');
  assert.deepEqual([app.installed.version, app.installed.status, app.installed.run], ['12.3', 'ready', 'running']);
  assert.equal(app.installed.updateAvailable, true, 'can be tried again later');
});

test('stopping, starting, the log and removing', async () => {
  const { admin, finish, find, helper } = await server();
  await finish(await admin('POST', '/api/apps/uptime-kuma/install', {}));
  assert.equal((await admin('POST', '/api/apps/uptime-kuma/stop')).body.app.installed.run, 'stopped');
  assert.equal((await admin('POST', '/api/apps/uptime-kuma/start')).body.app.installed.run, 'running');
  assert.match((await admin('GET', '/api/apps/uptime-kuma/log')).body.text, /Uptime Kuma/);

  assert.equal((await admin('DELETE', '/api/apps/uptime-kuma', {})).status, 400, 'must say whether to keep the data');
  const job = await finish(await admin('DELETE', '/api/apps/uptime-kuma', { deleteData: true }));
  assert.equal(job.status, 'succeeded');
  assert.equal((await find('uptime-kuma')).installed, null);
  assert.equal(helper.apps.has('uptime-kuma'), false);
  assert.equal((await admin('GET', '/api/apps/uptime-kuma/log')).status, 404);
});
