import type { FastifyInstance } from 'fastify';
import { me, requireAdmin, type AppContext } from './context.ts';

export async function settingsRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const admin = { preHandler: requireAdmin(ctx) };

  app.get('/api/settings', admin, async () => ({ settings: await ctx.settings.get() }));

  app.get('/api/settings/timezones', admin, async () => ({ timezones: await ctx.settings.timezones() }));

  app.put<{ Body: { hostname?: string; timezone?: string } }>(
    '/api/settings',
    {
      ...admin,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            hostname: { type: 'string', minLength: 1, maxLength: 63 },
            timezone: { type: 'string', minLength: 1, maxLength: 64 },
          },
        },
      },
    },
    async (request) => {
      const settings = await ctx.settings.update(request.body, me(request));
      // The server name is also its name on the network.
      if (request.body.hostname !== undefined) ctx.sharing.schedule();
      return { settings };
    },
  );

  /** The wizard's last step (or "skip for now"). */
  app.post('/api/setup/complete', admin, async (request, reply) => {
    ctx.settings.completeSetup(me(request));
    return reply.code(204).send();
  });

  app.get<{ Querystring: { limit?: number } }>(
    '/api/activity',
    {
      ...admin,
      schema: { querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 500 } } } },
    },
    async (request) => ({ entries: ctx.activity.list(request.query.limit ?? 100) }),
  );
}
