import type { FastifyInstance } from 'fastify';
import { notFound } from '../services/errors.ts';
import type { Layout } from '../storage/types.ts';
import { me, requireAdmin, requireUser, type AppContext } from './context.ts';

const DISK_PATH = '^/dev/[a-z0-9]+$';

const setupSchema = {
  type: 'object',
  required: ['devices'],
  additionalProperties: false,
  properties: {
    devices: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', pattern: DISK_PATH } },
    /** Must be exactly "ERASE" when a chosen drive has data on it. */
    confirmErase: { type: 'string', maxLength: 16 },
    /** With two or more drives: keep a copy of every file (default), or use all the space. */
    layout: { type: 'string', enum: ['mirror', 'all'] },
  },
} as const;

const addDiskSchema = {
  type: 'object',
  required: ['device'],
  additionalProperties: false,
  properties: {
    device: { type: 'string', pattern: DISK_PATH },
    confirmErase: { type: 'string', maxLength: 16 },
    /** For a pool without copies: start keeping copies ("mirror", default) or just add space ("all"). */
    layout: { type: 'string', enum: ['mirror', 'all'] },
  },
} as const;

export async function storageRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const admin = { preHandler: requireAdmin(ctx) };

  app.get('/api/storage', admin, async () => ctx.storage.overview());

  app.post<{ Body: { devices: string[]; confirmErase?: string; layout?: Layout } }>(
    '/api/storage/setup',
    { ...admin, schema: { body: setupSchema } },
    async (request, reply) => {
      const job = await ctx.storage.setup(
        request.body.devices,
        request.body.confirmErase === 'ERASE',
        request.body.layout ?? 'mirror',
        me(request),
      );
      return reply.code(202).send({ job });
    },
  );

  app.post<{ Body: { device: string; confirmErase?: string; layout?: Layout } }>(
    '/api/storage/disks',
    { ...admin, schema: { body: addDiskSchema } },
    async (request, reply) => {
      const job = await ctx.storage.addDisk(
        request.body.device,
        request.body.confirmErase === 'ERASE',
        request.body.layout ?? 'mirror',
        me(request),
      );
      return reply.code(202).send({ job });
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/jobs/:id',
    { preHandler: requireUser(ctx), schema: { params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } } } },
    async (request) => {
      const job = ctx.jobs.get(request.params.id);
      if (!job) throw notFound('That task no longer exists.');
      return { job };
    },
  );
}
