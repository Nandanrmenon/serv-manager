import { loadConfig } from './config.ts';
import { buildServer } from './server.ts';
import { PRODUCT_NAME, PRODUCT_VERSION } from './version.ts';

const config = loadConfig();
const { app, ctx } = await buildServer(config);

app.log.info(
  { system: config.system, dataDir: config.dataDir, ui: config.uiDir || '(none)' },
  `${PRODUCT_NAME} ${PRODUCT_VERSION} starting`,
);

ctx.sessions.purgeExpired();
const purgeTimer = setInterval(() => ctx.sessions.purgeExpired(), 3_600_000);
purgeTimer.unref();

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    app.log.info(`${signal} received, shutting down`);
    app.close().then(
      () => process.exit(0),
      (err: unknown) => {
        app.log.error({ err }, 'Error during shutdown');
        process.exit(1);
      },
    );
  });
}

try {
  await app.listen({ host: config.host, port: config.port });
} catch (err) {
  app.log.error({ err }, 'Failed to start');
  process.exit(1);
}

// Open storage if it did not open at boot (a mirror with a drive missing).
// Make sure every user has their Linux account (e.g. after an update or a restore).
// Then finish storage setup if it was interrupted.
ctx.storage
  .checkOnStartup()
  .then(() => ctx.users.reconcileAccounts())
  .catch((err: unknown) => app.log.warn({ err }, 'Could not check user accounts'))
  .then(() => ctx.storage.resumeSetup())
  .catch((err: unknown) => app.log.warn({ err }, 'Could not finish storage setup'))
  // Make Samba match the folders (e.g. after an update that changed the settings).
  .then(() => ctx.sharing.schedule());
