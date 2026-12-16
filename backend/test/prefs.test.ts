import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import type { Helper } from '../src/helper/client.ts';
import { MockHelper } from '../src/helper/mock.ts';
import { buildServer } from '../src/server.ts';
import { MockSystem } from '../src/system/mock.ts';

process.env.HORNBILL_LOG_LEVEL = 'silent';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function server() {
  const helper = new MockHelper({ speed: 0 });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hornbill-prefs-'));
  const { app } = await buildServer(
    { ...loadConfig(), system: 'mock', dataDir, uiDir: '' },
    { helper: helper as Helper, system: new MockSystem(helper), jobPollMs: 5, sharingDelayMs: 0 },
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
  const call = async (method: 'GET' | 'PUT', url: string, payload?: unknown, as = token) => {
    const res = await app.inject({ method, url, headers: as ? { authorization: `Bearer ${as}` } : {}, payload: payload as object });
    return { status: res.statusCode, body: res.body ? (res.json() as any) : null };
  };
  return { call };
}

test('each account keeps its own desktop layout', async () => {
  const { call } = await server();
  assert.deepEqual((await call('GET', '/api/me/prefs/desktop')).body, { value: null });

  const layout = { version: 1, wallpaper: 'dusk', windows: [{ id: 'storage', x: 40, y: 30, w: 800, h: 600 }] };
  assert.equal((await call('PUT', '/api/me/prefs/desktop', layout)).status, 204);
  assert.deepEqual((await call('GET', '/api/me/prefs/desktop')).body, { value: layout });

  // Saving again replaces it.
  await call('PUT', '/api/me/prefs/desktop', { version: 1, windows: [] });
  assert.deepEqual((await call('GET', '/api/me/prefs/desktop')).body, { value: { version: 1, windows: [] } });
});

test('the layout needs a signed-in account and has a size limit', async () => {
  const { call } = await server();
  assert.equal((await call('GET', '/api/me/prefs/desktop', undefined, '')).status, 401);
  assert.equal((await call('PUT', '/api/me/prefs/desktop', ['not', 'an', 'object'])).status, 400);
  const huge = { version: 1, junk: 'x'.repeat(70 * 1024) };
  assert.ok([413].includes((await call('PUT', '/api/me/prefs/desktop', huge)).status));
});

test('each preference is kept separately, and only known ones are accepted', async () => {
  const { call } = await server();
  const look = { theme: 'dark', accent: 'teal', corners: 'round' };
  assert.equal((await call('PUT', '/api/me/prefs/appearance', look)).status, 204);
  await call('PUT', '/api/me/prefs/desktop', { version: 1, windows: [] });
  assert.deepEqual((await call('GET', '/api/me/prefs/appearance')).body, { value: look });
  assert.equal((await call('GET', '/api/me/prefs/passwords')).status, 400);
  assert.equal((await call('PUT', '/api/me/prefs/anything', {})).status, 400);
});
