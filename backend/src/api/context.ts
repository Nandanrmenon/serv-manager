import type { FastifyReply, FastifyRequest } from 'fastify';
import type { SessionStore, SessionUser } from '../auth/sessions.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db/database.ts';
import type { StatsHub } from '../system/stats-hub.ts';
import type { SystemProvider } from '../system/types.ts';

/** Everything the route modules need, built once in server.ts. */
export interface AppContext {
  config: Config;
  db: Db;
  sessions: SessionStore;
  system: SystemProvider;
  statsHub: StatsHub;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

export function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7).trim() || null;
  return null;
}

/** preHandler: reject the request unless it carries a valid session. */
export function requireUser(ctx: AppContext) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const token = bearerToken(request);
    const user = token ? ctx.sessions.lookup(token) : null;
    if (!user) {
      return reply.code(401).send({ error: 'unauthorized', message: 'Please sign in.' });
    }
    request.user = user;
  };
}

export function requireAdmin(ctx: AppContext) {
  const check = requireUser(ctx);
  return async (request: FastifyRequest, reply: FastifyReply) => {
    await check(request, reply);
    if (reply.sent) return;
    if (!request.user?.isAdmin) {
      return reply.code(403).send({ error: 'forbidden', message: 'Only administrators can do this.' });
    }
  };
}
