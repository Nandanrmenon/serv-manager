import type { FastifyInstance } from 'fastify';
import type { AccessEntry } from '../services/folders.ts';
import { idParams, me, requireAdmin, requireUser, type AppContext } from './context.ts';

const accessSchema = {
  type: 'array',
  maxItems: 500,
  items: {
    type: 'object',
    required: ['userId', 'level'],
    additionalProperties: false,
    properties: {
      userId: { type: 'integer', minimum: 1 },
      level: { type: 'string', enum: ['edit', 'view'] },
    },
  },
} as const;

export async function folderRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const user = { preHandler: requireUser(ctx) };
  const admin = { preHandler: requireAdmin(ctx) };

  app.get('/api/folders', user, async (request) => ({
    storageReady: await ctx.folders.storageReady(),
    folders: ctx.folders.list(me(request)),
  }));

  app.post<{ Body: { name: string; access: AccessEntry[] } }>(
    '/api/folders',
    {
      ...admin,
      schema: {
        body: {
          type: 'object',
          required: ['name', 'access'],
          additionalProperties: false,
          properties: { name: { type: 'string', minLength: 1, maxLength: 64 }, access: accessSchema },
        },
      },
    },
    async (request, reply) => {
      const id = await ctx.folders.createShared(request.body.name, request.body.access, me(request));
      return reply.code(201).send({ folder: ctx.folders.get(id, me(request)) });
    },
  );

  app.patch<{
    Params: { id: number };
    Body: { name?: string; access?: AccessEntry[]; network?: boolean; guest?: boolean; timeMachine?: boolean };
  }>(
    '/api/folders/:id',
    {
      ...admin,
      schema: {
        params: idParams,
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 64 },
            access: accessSchema,
            network: { type: 'boolean' },
            guest: { type: 'boolean' },
            timeMachine: { type: 'boolean' },
          },
        },
      },
    },
    async (request) => {
      const { id } = request.params;
      const { name, access, network, guest, timeMachine } = request.body;
      if (name !== undefined) await ctx.folders.rename(id, name, me(request));
      if (access !== undefined) await ctx.folders.setAccess(id, access, me(request));
      if (network !== undefined || guest !== undefined || timeMachine !== undefined) {
        await ctx.folders.setNetworkOptions(id, { network, guest, timeMachine }, me(request));
      }
      return { folder: ctx.folders.get(id, me(request)) };
    },
  );

  app.get<{ Params: { id: number } }>(
    '/api/folders/:id/size',
    { ...user, schema: { params: idParams } },
    async (request) => ({ bytes: await ctx.folders.size(request.params.id, me(request)) }),
  );

  app.delete<{ Params: { id: number }; Body: { confirmName: string } }>(
    '/api/folders/:id',
    {
      ...admin,
      schema: {
        params: idParams,
        body: {
          type: 'object',
          required: ['confirmName'],
          additionalProperties: false,
          properties: { confirmName: { type: 'string', maxLength: 64 } },
        },
      },
    },
    async (request, reply) => {
      await ctx.folders.delete(request.params.id, request.body.confirmName, me(request));
      return reply.code(204).send();
    },
  );
}
