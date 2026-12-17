import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { alertRoutes } from './api/alerts.ts';
import { appRoutes } from './api/apps.ts';
import { loadCatalog } from './apps/catalog.ts';
import { authRoutes } from './api/auth.ts';
import type { AppContext } from './api/context.ts';
import { folderRoutes } from './api/folders.ts';
import { settingsRoutes } from './api/settings.ts';
import { prefsRoutes } from './api/prefs.ts';
import { sharingRoutes } from './api/sharing.ts';
import { storageRoutes } from './api/storage.ts';
import { systemRoutes } from './api/system.ts';
import { updateRoutes } from './api/updates.ts';
import { userRoutes } from './api/users.ts';
import { SessionStore } from './auth/sessions.ts';
import type { Config } from './config.ts';
import { openDatabase } from './db/database.ts';
import { HelperError, type Helper } from './helper/client.ts';
import { ActivityLog } from './services/activity.ts';
import { AlertService } from './services/alerts.ts';
import { AppService, type AppTiming } from './services/apps.ts';
import { AppError, helperErrorStatus } from './services/errors.ts';
import { FolderService } from './services/folders.ts';
import { JobRunner } from './services/jobs.ts';
import { Monitor } from './services/monitor.ts';
import { SettingsService } from './services/settings.ts';
import { SharingService } from './services/sharing.ts';
import { StorageService } from './services/storage.ts';
import { UpdateService } from './services/updates.ts';
import { UserService } from './services/users.ts';
import { createSystem } from './system/index.ts';
import { StatsHub } from './system/stats-hub.ts';
import type { SystemProvider } from './system/types.ts';

/** Test hooks: swap in a helper/system, and poll jobs faster. */
export interface ServerOverrides {
  helper?: Helper;
  system?: SystemProvider;
  jobPollMs?: number;
  /** Delay before applying sharing changes (tests use 0). */
  sharingDelayMs?: number;
  /** How long app jobs wait for an app to come up (tests use 0). */
  appTiming?: Partial<AppTiming>;
  /** Start the alert checks and update checks on timers (tests call them directly). */
  background?: boolean;
}

export async function buildServer(
  config: Config,
  overrides: ServerOverrides = {},
): Promise<{ app: FastifyInstance; ctx: AppContext & { monitor: Monitor } }> {
  const app = Fastify({
    logger: {
      level: process.env.HORNBILL_LOG_LEVEL ?? 'info',
      redact: ['req.headers.authorization', 'body.password', 'body.currentPassword', 'body.newPassword'],
    },
    trustProxy: false,
    bodyLimit: 1024 * 1024,
  });

  const db = openDatabase(config.dataDir);
  const created = overrides.helper && overrides.system ? null : createSystem(config);
  const helper = overrides.helper ?? created!.helper;
  const system = overrides.system ?? created!.system;

  const sessions = new SessionStore(db, config.sessionTtlHours);
  const activity = new ActivityLog(db);
  const jobs = new JobRunner(db, app.log);
  const folders = new FolderService(db, helper, activity, app.log);
  const users = new UserService({ db, helper, sessions, folders, activity }, app.log);
  const storage = new StorageService({ helper, jobs, folders, users, activity, log: app.log }, overrides.jobPollMs);
  const settings = new SettingsService(db, helper, activity);
  const sharing = new SharingService(
    { db, helper, folders, settings, activity, addresses: () => system.addresses() },
    app.log,
    overrides.sharingDelayMs,
  );

  const apps = new AppService(
    {
      db,
      helper,
      jobs,
      folders,
      settings,
      activity,
      catalog: loadCatalog(config.catalogDir, (msg) => app.log.warn(msg)),
      apiPort: config.port,
    },
    app.log,
    overrides.appTiming,
  );

  const updates = new UpdateService(
    {
      db,
      helper,
      activity,
      dataDir: config.dataDir,
      updateUrl: config.updateUrl,
      keyFile: config.updateKeyFile,
      mock: system.mode === 'mock',
    },
    app.log,
  );
  const alerts = new AlertService(
    {
      db,
      activity,
      // Links in emails and notifications: the server's first address on the network.
      link: () => {
        const ip = system.addresses()[0];
        return ip ? `http://${ip}${config.port === 80 ? '' : `:${config.port}`}/` : null;
      },
    },
    app.log,
  );
  updates.useAlerts(alerts);
  const monitor = new Monitor({ alerts, storage, apps, updates, system }, app.log);

  const ctx: AppContext = {
    config,
    db,
    helper,
    sessions,
    system,
    statsHub: new StatsHub(system, app.log),
    activity,
    jobs,
    folders,
    users,
    storage,
    settings,
    sharing,
    apps,
    alerts,
    updates,
  };

  app.decorateRequest('user', null);

  // Every error leaves the API as { error: code, message } with a message a person can read.
  app.setErrorHandler((err: FastifyError | AppError | HelperError, request, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.status).send({ error: err.code, message: err.message });
    }
    if (err instanceof HelperError) {
      const status = helperErrorStatus(err);
      if (status >= 500) request.log.error({ err }, 'Helper error');
      return reply.code(status).send({ error: err.code, message: err.message });
    }
    if ('validation' in err && err.validation) {
      return reply.code(400).send({ error: 'invalid_request', message: 'Some details are missing or not valid.' });
    }
    const status = 'statusCode' in err && err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status >= 500) request.log.error({ err }, 'Unhandled error');
    return reply.code(status).send({
      error: status >= 500 ? 'internal' : 'bad_request',
      message: status >= 500 ? 'Something went wrong on the server.' : err.message,
    });
  });

  if (config.devCors) {
    // `flutter run -d chrome` serves the UI from its own port during development.
    await app.register(cors, { origin: true, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] });
  }
  await app.register(websocket);

  await authRoutes(app, ctx);
  await systemRoutes(app, ctx);
  await storageRoutes(app, ctx);
  await folderRoutes(app, ctx);
  await userRoutes(app, ctx);
  await settingsRoutes(app, ctx);
  await prefsRoutes(app, ctx);
  await sharingRoutes(app, ctx);
  await appRoutes(app, ctx);
  await alertRoutes(app, ctx);
  await updateRoutes(app, ctx);

  await serveUi(app, config.uiDir);

  // Tests build servers with their own helper and run the checks themselves.
  if (overrides.background ?? !overrides.helper) {
    monitor.start();
    updates.start();
  }

  app.addHook('onClose', async () => {
    monitor.stop();
    updates.stop();
    await sharing.idle();
    db.close();
  });
  return { app, ctx: { ...ctx, monitor } };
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
