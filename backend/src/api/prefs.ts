import type { FastifyInstance } from 'fastify';
import { me, requireUser, type AppContext } from './context.ts';

/**
 * Per-account preferences the UI keeps on the server, so they follow the
 * person to any browser. Their content is the UI's business; the server only
 * stores them, per account, under a known key.
 *   desktop:    open windows and where they are
 *   appearance: light/dark, accent colour, corners, wallpaper
 */
const KEYS = ['desktop', 'appearance'] as const;
type PrefKey = (typeof KEYS)[number];

const MAX_BYTES = 64 * 1024;

const params = {
  type: 'object',
  required: ['key'],
  properties: { key: { type: 'string', enum: KEYS } },
} as const;

const body = { type: 'object', maxProperties: 32 } as const;

export async function prefsRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const user = { preHandler: requireUser(ctx) };

  app.get<{ Params: { key: PrefKey } }>('/api/me/prefs/:key', { ...user, schema: { params } }, async (request) => {
    const row = ctx.db
      .prepare('SELECT value FROM user_prefs WHERE user_id = ? AND key = ?')
      .get(me(request).id, request.params.key) as { value: string } | undefined;
    return { value: row ? (JSON.parse(row.value) as unknown) : null };
  });

  app.put<{ Params: { key: PrefKey }; Body: Record<string, unknown> }>(
    '/api/me/prefs/:key',
    { ...user, schema: { params, body }, bodyLimit: MAX_BYTES },
    async (request, reply) => {
      const value = JSON.stringify(request.body);
      if (Buffer.byteLength(value) > MAX_BYTES) {
        return reply.code(413).send({ error: 'too_large', message: 'These preferences are too large to save.' });
      }
      ctx.db
        .prepare(
          `INSERT INTO user_prefs (user_id, key, value) VALUES (?, ?, ?)
           ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value`,
        )
        .run(me(request).id, request.params.key, value);
      return reply.code(204).send();
    },
  );
}
