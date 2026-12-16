import type { FastifyInstance } from 'fastify';
import { me, requireAdmin, type AppContext } from './context.ts';

export async function settingsRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const admin = { preHandler: requireAdmin(ctx) };

  app.get('/api/settings', admin, async () => ({ settings: await ctx.settings.get() }));

  // Every zone, or with ?q= the best matches for a search ("new york", "kolkata").
  app.get<{ Querystring: { q?: string } }>(
    '/api/settings/timezones',
    { ...admin, schema: { querystring: { type: 'object', properties: { q: { type: 'string', maxLength: 64 } } } } },
    async (req) => {
      const zones = await ctx.settings.timezones();
      return { timezones: req.query.q?.trim() ? searchTimezones(zones, req.query.q) : zones };
    },
  );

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

const words = (s: string) => s.toLowerCase().replace(/[_/]+/g, ' ').split(/\s+/).filter(Boolean);

/** Zones whose name holds every word of the query; city matches first. At most 50. */
export function searchTimezones(zones: string[], query: string): string[] {
  const q = words(query);
  if (q.length === 0) return zones;
  const scored: { zone: string; rank: number }[] = [];
  for (const zone of zones) {
    const name = words(zone).join(' ');
    if (!q.every((w) => name.includes(w))) continue;
    const city = words(zone.split('/').at(-1)!).join(' ');
    const joined = q.join(' ');
    const rank = city === joined ? 0 : city.startsWith(joined) ? 1 : city.includes(joined) ? 2 : 3;
    scored.push({ zone, rank });
  }
  scored.sort((a, b) => a.rank - b.rank || a.zone.localeCompare(b.zone));
  return scored.slice(0, 50).map((s) => s.zone);
}
