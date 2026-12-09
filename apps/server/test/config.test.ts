import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.ts';

const VARS = [
  'DATA_DIR',
  'AUTH_SECRET',
  'ALLOW_SIGNUP',
  'STATIC_DIR',
  'TRUST_PROXY',
  'PORT',
  'HOST',
  'HTTPS_ENABLED',
  'TLS_HOST',
];

describe('loadConfig', () => {
  let saved: Record<string, string | undefined>;
  let dataDir: string;

  beforeEach(() => {
    saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
    for (const k of VARS) delete process.env[k];
    dataDir = join(mkdtempSync(join(tmpdir(), 'notes-config-')), 'data');
    process.env.DATA_DIR = dataDir;
    process.env.HTTPS_ENABLED = 'false';
  });

  afterEach(() => {
    for (const k of VARS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('starts the standalone development server over HTTP by default', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'sheafly-dev-'));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DATA_DIR: dir,
      HOST: '127.0.0.1',
      PORT: '0',
      AUTH_SECRET: 'a-test-secret-long-enough-for-better-auth',
    };
    delete env.HTTPS_ENABLED;
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('../../../scripts/dev-server.ts', import.meta.url))],
      { env },
    );
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        await once(child, 'exit');
      }
      rmSync(dir, { recursive: true, force: true });
    });
    const origin = await new Promise<string>((resolve, reject) => {
      let output = '';
      const timer = setTimeout(
        () => reject(new Error(`Development server did not start: ${output}`)),
        15000,
      );
      const fail = (error: Error) => {
        clearTimeout(timer);
        reject(error);
      };
      child.once('error', fail);
      child.once('exit', () => fail(new Error(`Development server exited: ${output}`)));
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        const match = output.match(/Server listening at (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
    });
    const response = await fetch(`${origin}/api/health`);
    assert.equal(response.status, 200);
  });

  it('uses safe defaults', () => {
    delete process.env.HTTPS_ENABLED;
    const config = loadConfig();
    assert.equal(config.dataDir, dataDir);
    assert.equal(config.dbFile, join(dataDir, 'notes.db'));
    assert.equal(config.allowSignup, true);
    assert.equal(config.trustProxy, false);
    assert.equal(config.port, 3000);
    assert.equal(config.host, '0.0.0.0');
    assert.ok(config.https);
    assert.equal(config.staticDir, resolve(import.meta.dirname, '../../client/dist'));
    assert.match(config.version, /^\d+\.\d+\.\d+/);
  });

  it('creates the data directory and a private secret key that is reused', () => {
    const first = loadConfig();
    const keyFile = join(dataDir, 'secret.key');
    assert.equal(statSync(keyFile).mode & 0o777, 0o600);
    assert.ok(first.secret.length >= 32);
    assert.equal(readFileSync(keyFile, 'utf8'), first.secret);
    assert.equal(loadConfig().secret, first.secret);
  });

  it('prefers AUTH_SECRET over the key file', () => {
    process.env.AUTH_SECRET = 'from-env';
    assert.equal(loadConfig().secret, 'from-env');
  });

  it('reads the remaining settings from the environment', () => {
    Object.assign(process.env, {
      ALLOW_SIGNUP: 'false',
      TRUST_PROXY: 'true',
      PORT: '8080',
      HOST: '127.0.0.1',
      STATIC_DIR: '/srv/www',
    });
    const config = loadConfig();
    assert.equal(config.allowSignup, false);
    assert.equal(config.trustProxy, true);
    assert.equal(config.port, 8080);
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.staticDir, '/srv/www');
  });

  it('only disables sign-ups for the exact value "false"', () => {
    process.env.ALLOW_SIGNUP = 'no';
    assert.equal(loadConfig().allowSignup, true);
  });

  it('allows HTTP mode for a trusted reverse proxy', () => {
    assert.equal(loadConfig().https, undefined);
  });

  it('rejects invalid HTTPS settings', () => {
    process.env.HTTPS_ENABLED = 'yes';
    assert.throws(() => loadConfig(), /HTTPS_ENABLED/);
    process.env.HTTPS_ENABLED = 'true';
    process.env.TLS_HOST = 'https://example.com:3000';
    assert.throws(() => loadConfig(), /TLS_HOST/);
  });
});
