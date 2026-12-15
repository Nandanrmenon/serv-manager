import type { FastifyInstance } from 'fastify';
import { hashPassword, passwordProblem, verifyPassword } from '../auth/passwords.ts';
import type { SessionUser } from '../auth/sessions.ts';
import { PRODUCT_NAME, PRODUCT_VERSION } from '../version.ts';
import { bearerToken, requireUser, type AppContext } from './context.ts';

/** Usernames become Linux accounts later, so they follow Linux rules. */
const USERNAME_PATTERN = '^[a-z_][a-z0-9_-]{0,31}$';
const RESERVED = new Set([
  'root', 'daemon', 'bin', 'sys', 'sync', 'games', 'man', 'lp', 'mail', 'news', 'uucp', 'proxy',
  'www-data', 'backup', 'list', 'irc', 'nobody', 'systemd-network', 'messagebus', 'sshd', 'syslog',
  'hornbillos', 'admin', 'docker', 'ubuntu',
]);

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

function userCount(ctx: AppContext): number {
  return (ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
}

export async function authRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const throttle = new LoginThrottle();

  /** Public: lets the UI decide between the setup wizard and the login screen. */
  app.get('/api/health', async () => ({
    ok: true,
    product: PRODUCT_NAME,
    version: PRODUCT_VERSION,
    setupRequired: userCount(ctx) === 0,
    systemMode: ctx.system.mode,
  }));

  /** Public, but only works once: creates the first administrator. */
  app.post<{ Body: { username: string; displayName: string; password: string } }>(
    '/api/setup/admin',
    { schema: { body: createAdminSchema } },
    async (request, reply) => {
      const { username, displayName, password } = request.body;
      if (RESERVED.has(username)) {
        return reply.code(400).send({ error: 'invalid_username', message: `"${username}" is reserved by the system.` });
      }
      const problem = passwordProblem(password);
      if (problem) return reply.code(400).send({ error: 'weak_password', message: problem });

      const passwordHash = await hashPassword(password);
      // Check and insert in one transaction so two browsers cannot both create the first admin.
      ctx.db.exec('BEGIN IMMEDIATE');
      let userId: number;
      try {
        if (userCount(ctx) > 0) {
          ctx.db.exec('ROLLBACK');
          return reply.code(409).send({ error: 'already_set_up', message: 'This server is already set up.' });
        }
        const result = ctx.db
          .prepare('INSERT INTO users (username, display_name, password_hash, is_admin) VALUES (?, ?, ?, 1)')
          .run(username, displayName.trim(), passwordHash);
        userId = Number(result.lastInsertRowid);
        ctx.db.exec('COMMIT');
      } catch (err) {
        ctx.db.exec('ROLLBACK');
        throw err;
      }
      request.log.info({ username }, 'First administrator created');
      const session = ctx.sessions.create(userId);
      const user: SessionUser = { id: userId, username, displayName: displayName.trim(), isAdmin: true };
      return reply.code(201).send({ ...session, user });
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

      const row = ctx.db
        .prepare('SELECT id, username, display_name, password_hash, is_admin FROM users WHERE username = ?')
        .get(request.body.username.trim()) as
        | { id: number; username: string; display_name: string; password_hash: string; is_admin: number }
        | undefined;
      // Verify against a dummy hash when the user is unknown, so timing does not reveal valid usernames.
      const ok = await verifyPassword(request.body.password, row?.password_hash ?? DUMMY_HASH).catch(() => false);
      if (!row || !ok) {
        throttle.fail(key);
        request.log.warn({ username: request.body.username }, 'Failed login');
        return reply.code(401).send({ error: 'invalid_credentials', message: 'Wrong username or password.' });
      }

      throttle.succeed(key);
      const session = ctx.sessions.create(row.id);
      return {
        ...session,
        user: { id: row.id, username: row.username, displayName: row.display_name, isAdmin: row.is_admin === 1 },
      };
    },
  );

  app.post('/api/auth/logout', { preHandler: requireUser(ctx) }, async (request, reply) => {
    const token = bearerToken(request);
    if (token) ctx.sessions.revoke(token);
    return reply.code(204).send();
  });

  app.get('/api/auth/me', { preHandler: requireUser(ctx) }, async (request) => ({ user: request.user }));
}

/** A valid hash of a random password, used only to equalise login timing. */
const DUMMY_HASH = await hashPassword(crypto.randomUUID());
