// Entry point: read config, open the database, start the server.
import { loadConfig } from './config.ts';
import { openDb } from '@sheafly/db';
import { buildApp } from './app.ts';

const config = loadConfig();

const app = buildApp({
  db: openDb(config.dbFile),
  secret: config.secret,
  allowSignup: config.allowSignup,
  staticDir: config.staticDir,
  logger: true,
  trustProxy: config.trustProxy,
  https: config.https,
  version: config.version,
});

if (config.https && !process.env.TLS_HOST)
  app.log.warn('TLS_HOST is not set; the HTTPS certificate is valid only for loopback addresses.');

await app.listen({ port: config.port, host: config.host });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    process.exit(0);
  });
}
