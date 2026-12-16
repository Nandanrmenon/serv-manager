import type { FastifyInstance } from 'fastify';
import { me, requireAdmin, type AppContext } from './context.ts';

const appParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,31}$' } },
} as const;

/** Setting values: ports and folder ids are both whole numbers. */
const settingsSchema = {
  type: 'object',
  maxProperties: 16,
  additionalProperties: { type: 'integer', minimum: 1, maximum: 9_999_999 },
} as const;

type Id = { Params: { id: string } };

export async function appRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const admin = { preHandler: requireAdmin(ctx) };

  /** The catalog, with what is installed, running and has an update. */
  app.get('/api/apps', admin, async () => ctx.apps.list());

  app.post<Id & { Body: { settings?: Record<string, number> } }>(
    '/api/apps/:id/install',
    {
      ...admin,
      schema: {
        params: appParams,
        body: { type: 'object', additionalProperties: false, properties: { settings: settingsSchema } },
      },
    },
    async (request, reply) =>
      reply.code(202).send({ job: await ctx.apps.install(request.params.id, request.body.settings ?? {}, me(request)) }),
  );

  app.put<Id & { Body: { settings: Record<string, number> } }>(
    '/api/apps/:id/settings',
    {
      ...admin,
      schema: {
        params: appParams,
        body: { type: 'object', required: ['settings'], additionalProperties: false, properties: { settings: settingsSchema } },
      },
    },
    async (request, reply) =>
      reply.code(202).send({ job: await ctx.apps.reconfigure(request.params.id, request.body.settings, me(request)) }),
  );

  app.post<Id>('/api/apps/:id/update', { ...admin, schema: { params: appParams } }, async (request, reply) =>
    reply.code(202).send({ job: await ctx.apps.update(request.params.id, me(request)) }),
  );

  app.post<Id>('/api/apps/:id/undo-update', { ...admin, schema: { params: appParams } }, async (request, reply) =>
    reply.code(202).send({ job: await ctx.apps.undoUpdate(request.params.id, me(request)) }),
  );

  app.post<Id>('/api/apps/:id/start', { ...admin, schema: { params: appParams } }, async (request) => ({
    app: await ctx.apps.setRunning(request.params.id, true, me(request)),
  }));

  app.post<Id>('/api/apps/:id/stop', { ...admin, schema: { params: appParams } }, async (request) => ({
    app: await ctx.apps.setRunning(request.params.id, false, me(request)),
  }));

  app.get<Id>('/api/apps/:id/log', { ...admin, schema: { params: appParams } }, async (request) => ({
    text: await ctx.apps.appLog(request.params.id),
  }));

  app.delete<Id & { Body: { deleteData: boolean } }>(
    '/api/apps/:id',
    {
      ...admin,
      schema: {
        params: appParams,
        body: { type: 'object', required: ['deleteData'], additionalProperties: false, properties: { deleteData: { type: 'boolean' } } },
      },
    },
    async (request, reply) =>
      reply.code(202).send({ job: await ctx.apps.remove(request.params.id, request.body.deleteData, me(request)) }),
  );
}
