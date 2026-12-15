import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { authRoutes } from './api/auth.ts';
import type { AppContext } from './api/context.ts';
import { systemRoutes } from './api/system.ts';
import { SessionStore } from './auth/sessions.ts';
import type { Config } from './config.ts';
import { openDatabase } from './db/database.ts';
import { createSystem } from './system/index.ts';
import { StatsHub } from './system/stats-hub.ts';

export async function buildServer(config: Config): Promise<{ app: FastifyInstance; ctx: AppContext }> {
  const app = Fastify({
    logger: {
      level: process.env.HORNBILL_LOG_LEVEL ?? 'info',
      redact: ['req.headers.authorization', 'body.password'],
    },
    trustProxy: false,
    bodyLimit: 1024 * 1024,
  });

  const db = openDatabase(config.dataDir);
  const system = createSystem(config);
  const ctx: AppContext = {
    config,
    db,
    sessions: new SessionStore(db, config.sessionTtlHours),
    system,
    statsHub: new StatsHub(system, app.log),
  };

  app.decorateRequest('user', null);

  if (config.devCors) {
    // `flutter run -d chrome` serves the UI from its own port during development.
    await app.register(cors, { origin: true, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] });
  }
  await app.register(websocket);

  await authRoutes(app, ctx);
  await systemRoutes(app, ctx);

  await serveUi(app, config.uiDir);

  app.addHook('onClose', async () => db.close());
  return { app, ctx };
}

/** Serves the built Flutter app, falling back to index.html for client-side routes. */
async function serveUi(app: FastifyInstance, uiDir: string): Promise<void> {
  const index = uiDir ? path.join(uiDir, 'index.html') : '';
  if (!index || !fs.existsSync(index)) {
    app.log.info('No UI build found; serving the API only');
    app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'not_found' }));
    return;
  }
  await app.register(fastifyStatic, { root: path.resolve(uiDir), wildcard: false });
  app.setNotFoundHandler((request, reply) => {
    if (request.method !== 'GET' || request.url.startsWith('/api/')) {
      return reply.code(404).send({ error: 'not_found' });
    }
    return reply.sendFile('index.html');
  });
}
