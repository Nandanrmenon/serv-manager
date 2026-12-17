import type { FastifyInstance } from 'fastify';
import { me, requireAdmin, type AppContext } from './context.ts';

export async function updateRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const admin = { preHandler: requireAdmin(ctx) };

  app.get('/api/updates', admin, async () => ({ updates: await ctx.updates.state() }));

  app.post('/api/updates/check', admin, async () => ({ updates: await ctx.updates.check() }));

  /** Starts the update; the server restarts during it. Follow GET /api/updates. */
  app.post('/api/updates/install', admin, async (request, reply) =>
    reply.code(202).send({ updates: await ctx.updates.install(me(request)) }),
  );

  /** Restarts the whole server a few seconds from now (after this answer is sent). */
  app.post('/api/system/restart', admin, async (request, reply) => {
    await ctx.helper.call('system.restart');
    ctx.activity.record(me(request), 'Restarted the server');
    return reply.code(202).send();
  });
}
