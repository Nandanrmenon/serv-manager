import type { FastifyInstance } from 'fastify';
import { me, requireAdmin, requireUser, type AppContext } from './context.ts';

export async function sharingRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const user = { preHandler: requireUser(ctx) };
  const admin = { preHandler: requireAdmin(ctx) };

  /** Sharing on or off, whether it is running, who is connected. */
  app.get('/api/sharing', admin, async () => ({ sharing: await ctx.sharing.status() }));

  app.put<{ Body: { enabled: boolean } }>(
    '/api/sharing',
    {
      ...admin,
      schema: {
        body: {
          type: 'object',
          required: ['enabled'],
          additionalProperties: false,
          properties: { enabled: { type: 'boolean' } },
        },
      },
    },
    async (request) => ({ sharing: await ctx.sharing.setEnabled(request.body.enabled, me(request)) }),
  );

  /** For everyone: the addresses to open folders from other devices. */
  app.get('/api/sharing/connect', user, async () => ({ connect: await ctx.sharing.connectInfo() }));
}
