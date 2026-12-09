import type { FastifyInstance } from 'fastify';
import { toAuthRequest, type AppContext } from '../app.ts';

/**
 * `GET /api/events`: a Server-Sent Events stream that tells the browser when to sync.
 * The session cookie authenticates the connection.
 */
export function registerEventRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/events', async (req, reply) => {
    const q = req.query as { clientId?: string };
    const request = toAuthRequest(req);
    const current = await ctx.auth.getSession(request);
    if (!current) return reply.code(401).send({ error: 'Unauthorized' });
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
    const validate = async () => {
      if (Date.now() >= current.expiresAt) return false;
      try {
        const latest = await ctx.auth.getSession(request);
        return latest?.id === current.id && latest.expiresAt > Date.now();
      } catch (error) {
        req.log.error({ err: error }, 'Failed to validate event stream session');
        return false;
      }
    };
    const remove = ctx.sse.add(current.user.id, {
      res,
      clientId: String(q.clientId ?? ''),
      sessionId: current.id,
      validate,
    });
    // Keeps proxies from closing an idle connection.
    const ping = setInterval(() => {
      validate().then(
        (valid) => {
          if (!valid) res.end();
          else if (!res.destroyed && !res.writableEnded) res.write(`: ping\n\n`);
        },
        (error: unknown) => {
          req.log.error({ err: error }, 'Failed to validate event stream session');
          res.end();
        },
      );
    }, 25000);
    let expiry: ReturnType<typeof setTimeout>;
    const scheduleExpiry = () => {
      const remaining = current.expiresAt - Date.now();
      expiry = setTimeout(
        () => {
          if (Date.now() >= current.expiresAt) res.end();
          else scheduleExpiry();
        },
        Math.min(Math.max(remaining, 0), 2_147_483_647),
      );
    };
    scheduleExpiry();
    res.on('close', () => {
      clearInterval(ping);
      clearTimeout(expiry);
      remove();
    });
    try {
      if (!(await validate())) res.end();
    } catch (error) {
      req.log.error({ err: error }, 'Failed to validate event stream session');
      res.end();
    }
  });
}
