import type { FastifyInstance } from 'fastify';
import { USERNAME_PATTERN, type NewUser } from '../services/users.ts';
import { idParams, me, requireAdmin, type AppContext } from './context.ts';

export async function userRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const admin = { preHandler: requireAdmin(ctx) };

  app.get('/api/users', admin, async () => ({ users: ctx.users.list() }));

  app.post<{ Body: NewUser }>(
    '/api/users',
    {
      ...admin,
      schema: {
        body: {
          type: 'object',
          required: ['username', 'displayName', 'password', 'isAdmin', 'access'],
          additionalProperties: false,
          properties: {
            username: { type: 'string', pattern: USERNAME_PATTERN },
            displayName: { type: 'string', minLength: 1, maxLength: 64 },
            password: { type: 'string', minLength: 1, maxLength: 256 },
            isAdmin: { type: 'boolean' },
            access: {
              type: 'array',
              maxItems: 500,
              items: {
                type: 'object',
                required: ['folderId', 'level'],
                additionalProperties: false,
                properties: {
                  folderId: { type: 'integer', minimum: 1 },
                  level: { type: 'string', enum: ['edit', 'view'] },
                },
              },
            },
          },
        },
      },
    },
    async (request, reply) => reply.code(201).send({ user: await ctx.users.create(request.body, me(request)) }),
  );

  app.patch<{ Params: { id: number }; Body: { displayName?: string; isAdmin?: boolean; disabled?: boolean } }>(
    '/api/users/:id',
    {
      ...admin,
      schema: {
        params: idParams,
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            displayName: { type: 'string', minLength: 1, maxLength: 64 },
            isAdmin: { type: 'boolean' },
            disabled: { type: 'boolean' },
          },
        },
      },
    },
    async (request) => ({ user: await ctx.users.update(request.params.id, request.body, me(request)) }),
  );

  app.post<{ Params: { id: number }; Body: { password: string } }>(
    '/api/users/:id/password',
    {
      ...admin,
      schema: {
        params: idParams,
        body: {
          type: 'object',
          required: ['password'],
          additionalProperties: false,
          properties: { password: { type: 'string', minLength: 1, maxLength: 256 } },
        },
      },
    },
    async (request, reply) => {
      await ctx.users.resetPassword(request.params.id, request.body.password, me(request));
      return reply.code(204).send();
    },
  );

  app.delete<{ Params: { id: number }; Body: { keepFiles: boolean } }>(
    '/api/users/:id',
    {
      ...admin,
      schema: {
        params: idParams,
        body: {
          type: 'object',
          required: ['keepFiles'],
          additionalProperties: false,
          properties: { keepFiles: { type: 'boolean' } },
        },
      },
    },
    async (request) => ctx.users.remove(request.params.id, request.body.keepFiles, me(request)),
  );
}
