import Fastify, { type FastifyRequest, type FastifyReply } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import type { Db } from '@sheafly/db';
import { createAuthProvider, type AuthProvider } from '@sheafly/auth';
import { createSseHub, type SseHub } from './sse.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerSyncRoutes } from './routes/sync.ts';
import { registerEventRoutes } from './routes/events.ts';
import { registerStaticRoutes } from './routes/static.ts';
import type { SecureContextOptions } from 'node:tls';

export interface AppOptions {
  db: Db;
  secret: string;
  allowSignup: boolean;
  staticDir?: string;
  logger?: boolean;
  trustProxy?: boolean;
  https?: SecureContextOptions;
  /** Reported by `/api/health`. */
  version?: string;
  auth?: AuthProvider;
}

/** Everything a route module needs, created once in `buildApp`. */
export interface AppContext {
  db: Db;
  auth: AuthProvider;
  sse: SseHub;
  requireUser(req: FastifyRequest, reply: FastifyReply): Promise<string | null>;
}

export function toAuthRequest(req: FastifyRequest, includeBody = false): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const part of value) headers.append(key, part);
    else if (value !== undefined) headers.set(key, value);
  }
  const route = req.routeOptions.url;
  if (!route) throw new Error('Authentication requires a matched route');
  const url = new URL(route, `${req.protocol}://${req.host}`);
  const query = req.url.indexOf('?');
  if (query !== -1) url.search = req.url.slice(query);
  return new Request(url, {
    method: includeBody ? req.method : 'GET',
    headers,
    ...(includeBody && req.method === 'POST' ? { body: JSON.stringify(req.body ?? {}) } : {}),
  });
}

/** Creates the Fastify app. Kept separate from `index.ts` so tests can build one without listening on a port. */
export function buildApp(opts: AppOptions) {
  const { db } = opts;
  const auth =
    opts.auth ?? createAuthProvider({ db, secret: opts.secret, allowSignup: opts.allowSignup });
  const app = Fastify({
    logger: opts.logger
      ? {
          serializers: {
            // Never log the SSE auth token from the query string.
            req: (req) => ({
              method: req.method,
              url: req.url.replace(/token=[^&]*/, 'token=[redacted]'),
              remoteAddress: req.ip,
            }),
          },
        }
      : false,
    bodyLimit: 50 * 1024 * 1024,
    trustProxy: opts.trustProxy ?? false,
    ...(opts.https ? { https: opts.https } : {}),
  });

  const sse = createSseHub();

  const ctx: AppContext = {
    db,
    auth,
    sse,
    async requireUser(req, reply) {
      const userId = (await auth.getSession(toAuthRequest(req)))?.user.id ?? null;
      if (!userId) reply.code(401).send({ error: 'Unauthorized' });
      return userId;
    },
  };

  app.addHook('onRequest', async (req, reply) => {
    const path = req.routeOptions.url;
    if (
      path &&
      (path.startsWith('/api/auth/') ||
        path === '/api/me' ||
        path === '/api/sync' ||
        path === '/api/events') &&
      req.protocol !== 'https'
    ) {
      const localHost = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(req.hostname);
      const localIp = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip);
      if (!localHost || !localIp)
        return reply.code(403).send({ error: 'HTTPS is required for authentication' });
    }
    if (req.method === 'GET' || req.method === 'HEAD') return;
    const origin = req.headers.origin;
    if (origin && origin !== new URL(`${req.protocol}://${req.host}`).origin)
      return reply.code(403).send({ error: 'Invalid origin' });
  });

  app.get('/api/health', async () => ({ ok: true, version: opts.version ?? 'dev' }));
  app.register(async (scope) => {
    await scope.register(rateLimit, {
      global: false,
      errorResponseBuilder: (_req, context) => ({
        statusCode: 429,
        error: `Too many requests. Try again in ${context.after}.`,
      }),
    });
    registerAuthRoutes(scope, ctx);
  });
  registerSyncRoutes(app, ctx);
  registerEventRoutes(app, ctx);
  registerStaticRoutes(app, opts.staticDir);

  // preClose, not onClose: open event streams would otherwise stop the server from closing.
  app.addHook('preClose', async () => sse.closeAll());

  return app;
}
