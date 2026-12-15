import type { FastifyInstance } from 'fastify';
import { hashPassword } from '../auth/passwords.ts';
import { USERNAME_PATTERN } from '../services/users.ts';
import { PRODUCT_NAME, PRODUCT_VERSION } from '../version.ts';
import { bearerToken, me, requireUser, type AppContext } from './context.ts';

const credentialsSchema = {
  type: 'object',
  required: ['username', 'password'],
  additionalProperties: false,
  properties: {
    username: { type: 'string', minLength: 1, maxLength: 64 },
    password: { type: 'string', minLength: 1, maxLength: 256 },
  },
} as const;

const createAdminSchema = {
  type: 'object',
  required: ['username', 'displayName', 'password'],
  additionalProperties: false,
  properties: {
    username: { type: 'string', pattern: USERNAME_PATTERN },
    displayName: { type: 'string', minLength: 1, maxLength: 64 },
    password: { type: 'string', minLength: 1, maxLength: 256 },
  },
} as const;

const changePasswordSchema = {
  type: 'object',
  required: ['currentPassword', 'newPassword'],
  additionalProperties: false,
  properties: {
    currentPassword: { type: 'string', minLength: 1, maxLength: 256 },
    newPassword: { type: 'string', minLength: 1, maxLength: 256 },
  },
} as const;

/** Slows down password guessing: per client address, in memory. */
class LoginThrottle {
  private readonly failures = new Map<string, { count: number; until: number }>();

  blockedFor(key: string): number {
    const entry = this.failures.get(key);
    if (!entry) return 0;
    return Math.max(0, entry.until - Date.now());
  }

  fail(key: string): void {
    const entry = this.failures.get(key) ?? { count: 0, until: 0 };
    entry.count += 1;
    // Free attempts first, then 2s, 4s, 8s ... capped at 5 minutes.
    entry.until = entry.count < 5 ? 0 : Date.now() + Math.min(300_000, 1000 * 2 ** (entry.count - 4));
    this.failures.set(key, entry);
  }

  succeed(key: string): void {
    this.failures.delete(key);
  }
}

/** A valid hash of a random password, used only to equalise login timing. */
const DUMMY_HASH = await hashPassword(crypto.randomUUID());

export async function authRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const throttle = new LoginThrottle();

  /** Public: lets the UI decide between creating the first account and signing in. */
  app.get('/api/health', async () => ({
    ok: true,
    product: PRODUCT_NAME,
    version: PRODUCT_VERSION,
    setupRequired: ctx.users.count() === 0,
    systemMode: ctx.system.mode,
  }));

  /** Public, but only works once: creates the first administrator. */
  app.post<{ Body: { username: string; displayName: string; password: string } }>(
    '/api/setup/admin',
    { schema: { body: createAdminSchema } },
    async (request, reply) => {
      if (ctx.users.count() > 0) {
        return reply.code(409).send({ error: 'already_set_up', message: 'This server is already set up.' });
      }
      const user = await ctx.users.create({ ...request.body, isAdmin: true, access: [] }, null);
      ctx.activity.record(
        { id: user.id, username: user.username, displayName: user.displayName, isAdmin: true },
        'Created the first administrator account',
      );
      request.log.info({ username: user.username }, 'First administrator created');
      const session = ctx.sessions.create(user.id);
      return reply.code(201).send({
        ...session,
        user: { id: user.id, username: user.username, displayName: user.displayName, isAdmin: true },
        setupComplete: ctx.settings.setupComplete(),
      });
    },
  );

  app.post<{ Body: { username: string; password: string } }>(
    '/api/auth/login',
    { schema: { body: credentialsSchema } },
    async (request, reply) => {
      const key = request.ip;
      const wait = throttle.blockedFor(key);
      if (wait > 0) {
        reply.header('retry-after', Math.ceil(wait / 1000));
        return reply.code(429).send({ error: 'too_many_attempts', message: 'Too many attempts. Please wait a moment.' });
      }

      const result = await ctx.users.authenticate(request.body.username, request.body.password, DUMMY_HASH);
      if (result === null) {
        throttle.fail(key);
        request.log.warn({ username: request.body.username }, 'Failed login');
        return reply.code(401).send({ error: 'invalid_credentials', message: 'Wrong username or password.' });
      }
      if (result === 'disabled') {
        return reply
          .code(403)
          .send({ error: 'account_disabled', message: 'This account has been turned off. Ask an administrator.' });
      }

      throttle.succeed(key);
      await ctx.users.afterSignIn(result.id, request.body.password);
      const session = ctx.sessions.create(result.id);
      return {
        ...session,
        user: { id: result.id, username: result.username, displayName: result.display_name, isAdmin: result.is_admin === 1 },
        setupComplete: ctx.settings.setupComplete(),
      };
    },
  );

  app.post('/api/auth/logout', { preHandler: requireUser(ctx) }, async (request, reply) => {
    const token = bearerToken(request);
    if (token) ctx.sessions.revoke(token);
    return reply.code(204).send();
  });

  app.get('/api/auth/me', { preHandler: requireUser(ctx) }, async (request) => ({
    user: request.user,
    setupComplete: ctx.settings.setupComplete(),
  }));

  app.post<{ Body: { currentPassword: string; newPassword: string } }>(
    '/api/auth/password',
    { preHandler: requireUser(ctx), schema: { body: changePasswordSchema } },
    async (request, reply) => {
      await ctx.users.changeOwnPassword(
        me(request),
        request.body.currentPassword,
        request.body.newPassword,
        bearerToken(request)!,
      );
      return reply.code(204).send();
    },
  );
}
