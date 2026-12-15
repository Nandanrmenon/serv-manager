import type { FastifyInstance } from 'fastify';
import { requireUser, type AppContext } from './context.ts';

export async function systemRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const auth = { preHandler: requireUser(ctx) };

  app.get('/api/system/info', auth, async () => ctx.system.info());

  app.get('/api/system/stats', auth, async () => ctx.statsHub.current());

  app.get('/api/system/disks', auth, async () => ({ disks: await ctx.system.disks() }));

  /**
   * Live stats for the dashboard. Browsers cannot set headers on a WebSocket,
   * so the session token is the first message the client sends.
   */
  app.get('/api/ws/stats', { websocket: true }, (socket, request) => {
    let unsubscribe: (() => void) | null = null;
    const authTimeout = setTimeout(() => socket.close(4401, 'unauthorized'), 5000);

    socket.on('message', (raw) => {
      if (unsubscribe) return; // only the first message (auth) is meaningful
      let token: unknown;
      try {
        token = (JSON.parse(raw.toString()) as { token?: unknown }).token;
      } catch {
        token = null;
      }
      const user = typeof token === 'string' ? ctx.sessions.lookup(token) : null;
      clearTimeout(authTimeout);
      if (!user) {
        socket.close(4401, 'unauthorized');
        return;
      }
      unsubscribe = ctx.statsHub.subscribe((stats) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ type: 'stats', data: stats }));
      });
    });

    socket.on('close', () => {
      clearTimeout(authTimeout);
      unsubscribe?.();
    });
    socket.on('error', (err) => request.log.warn({ err }, 'Stats socket error'));
  });
}
