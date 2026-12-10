import type { FastifyInstance } from 'fastify';
import type { ConfigResponse } from '@sheafly/shared';
import { toAuthRequest, type AppContext } from '../app.ts';

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/config', async (): Promise<ConfigResponse> => ({
    allowSignup: await ctx.auth.signupOpen(),
  }));

  for (const path of [
    '/api/auth/signup',
    '/api/auth/login',
    '/api/auth/logout',
    '/api/auth/profile',
    '/api/auth/change-password',
  ]) {
    app.post(
      path,
      { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
      async (req, reply) => {
        const request = toAuthRequest(req, true);
        const current = path === '/api/auth/logout' ? await ctx.auth.getSession(request) : null;
        const result = await ctx.auth.handle(request, req.ip);
        if (result.ok && current) ctx.sse.closeSession(current.id);
        reply.code(result.status);
        for (const [key, value] of result.headers) {
          if (key !== 'set-cookie' && key !== 'content-length') reply.header(key, value);
        }
        const cookies = result.headers.getSetCookie();
        if (cookies.length) reply.header('set-cookie', cookies);
        return reply.send(await result.text());
      },
    );
  }

  app.get('/api/me', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const current = await ctx.auth.getSession(toAuthRequest(req));
    if (!current) return reply.code(401).send({ error: 'Unauthorized' });
    return current.user;
  });
}
