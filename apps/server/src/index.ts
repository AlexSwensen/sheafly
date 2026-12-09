// Entry point: read config, open the database, start the server.
import { loadConfig } from './config.ts';
import { openDb } from '@sheafly/db';
import { buildApp } from './app.ts';
import { Server as HttpsServer } from 'node:https';
import { scheduleTlsRenewal } from './tls.ts';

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

if (config.https) {
  if (!(app.server instanceof HttpsServer)) throw new Error('HTTPS server was not initialized.');
  const stopRenewal = scheduleTlsRenewal(app.server, config.dataDir, config.tlsHost, (error) =>
    app.log.error({ err: error }, 'Failed to renew HTTPS certificate; will retry tomorrow.'),
  );
  app.addHook('onClose', async () => stopRenewal());
}

await app.listen({ port: config.port, host: config.host });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    process.exit(0);
  });
}
