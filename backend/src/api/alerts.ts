import type { FastifyInstance } from 'fastify';
import { me, requireAdmin, type AppContext } from './context.ts';

const level = { type: 'string', enum: ['critical', 'warning', 'info'] };
const text = (max: number) => ({ type: 'string', maxLength: max });

export async function alertRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const admin = { preHandler: requireAdmin(ctx) };

  app.get('/api/alerts', admin, async () => ctx.alerts.list());

  app.post<{ Params: { id: number } }>(
    '/api/alerts/:id/dismiss',
    { ...admin, schema: { params: { type: 'object', properties: { id: { type: 'integer', minimum: 1 } } } } },
    async (request, reply) => {
      ctx.alerts.dismiss(request.params.id);
      return reply.code(204).send();
    },
  );

  app.get('/api/alerts/channels', admin, async () => ({ channels: ctx.alerts.channelsView() }));

  app.put<{ Body: Parameters<AppContext['alerts']['setChannels']>[0] }>(
    '/api/alerts/channels',
    {
      ...admin,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['minLevel', 'email', 'ntfy'],
          properties: {
            minLevel: level,
            email: {
              type: ['object', 'null'],
              additionalProperties: false,
              required: ['host', 'port', 'security', 'username', 'from', 'to'],
              properties: {
                host: { type: 'string', minLength: 1, maxLength: 253, pattern: '^[A-Za-z0-9.-]+$' },
                port: { type: 'integer', minimum: 1, maximum: 65535 },
                security: { type: 'string', enum: ['tls', 'starttls', 'none'] },
                username: text(254),
                // Left out: keep the saved password.
                password: text(1024),
                from: text(254),
                to: { type: 'string', minLength: 3, maxLength: 1000 },
              },
            },
            ntfy: {
              type: ['object', 'null'],
              additionalProperties: false,
              required: ['server', 'topic'],
              properties: {
                server: { type: 'string', minLength: 8, maxLength: 300, pattern: '^https?://' },
                topic: { type: 'string', minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_-]+$' },
                token: text(512),
              },
            },
          },
        },
      },
    },
    async (request) => ({ channels: ctx.alerts.setChannels(request.body, me(request)) }),
  );

  app.post<{ Body: { channel: 'email' | 'ntfy' } }>(
    '/api/alerts/test',
    {
      ...admin,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['channel'],
          properties: { channel: { type: 'string', enum: ['email', 'ntfy'] } },
        },
      },
    },
    async (request, reply) => {
      await ctx.alerts.test(request.body.channel);
      return reply.code(204).send();
    },
  );
}
