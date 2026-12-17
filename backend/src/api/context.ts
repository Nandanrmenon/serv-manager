import type { FastifyReply, FastifyRequest } from 'fastify';
import type { SessionStore, SessionUser } from '../auth/sessions.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db/database.ts';
import type { Helper } from '../helper/client.ts';
import type { ActivityLog } from '../services/activity.ts';
import type { AlertService } from '../services/alerts.ts';
import type { AppService } from '../services/apps.ts';
import type { FolderService } from '../services/folders.ts';
import type { JobRunner } from '../services/jobs.ts';
import type { SettingsService } from '../services/settings.ts';
import type { SharingService } from '../services/sharing.ts';
import type { StorageService } from '../services/storage.ts';
import type { UpdateService } from '../services/updates.ts';
import type { UserService } from '../services/users.ts';
import type { StatsHub } from '../system/stats-hub.ts';
import type { SystemProvider } from '../system/types.ts';

/** Everything the route modules need, built once in server.ts. */
export interface AppContext {
  config: Config;
  db: Db;
  helper: Helper;
  sessions: SessionStore;
  system: SystemProvider;
  statsHub: StatsHub;
  activity: ActivityLog;
  jobs: JobRunner;
  folders: FolderService;
  users: UserService;
  storage: StorageService;
  settings: SettingsService;
  sharing: SharingService;
  apps: AppService;
  alerts: AlertService;
  updates: UpdateService;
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

/** The signed-in user; only call after requireUser/requireAdmin. */
export function me(request: FastifyRequest): SessionUser {
  return request.user!;
}

/** Route param ":id" as a positive integer. */
export const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'integer', minimum: 1 } },
} as const;
