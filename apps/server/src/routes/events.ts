import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.ts';

/**
 * `GET /api/events`: a Server-Sent Events stream that tells the browser when to sync.
 * The session cookie authenticates the connection.
 */
export function registerEventRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/events', async (req, reply) => {
    const q = req.query as { clientId?: string };
    const userId = await ctx.requireUser(req, reply);
    if (!userId) return;
    if (reply.raw.destroyed) return;

    // Take over the raw response: Fastify must not end it.
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`retry: 3000\n\n`);
    const remove = ctx.sse.add(userId, { res, clientId: String(q.clientId ?? '') });
    // Keeps proxies from closing an idle connection.
    const ping = setInterval(() => res.write(`: ping\n\n`), 25000);
    res.on('close', () => {
      clearInterval(ping);
      remove();
    });
  });
}
