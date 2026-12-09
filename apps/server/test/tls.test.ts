import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:https';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TLSSocket } from 'node:tls';
import { promisify } from 'node:util';
import { openDb } from '@sheafly/db';
import { buildApp } from '../src/app.ts';
import { loadOrCreateTls, scheduleTlsRenewal } from '../src/tls.ts';
import { note } from './helpers.ts';

describe('local HTTPS', () => {
  it('reuses its CA, rotates the server certificate for a new address, and keeps keys private', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'sheafly-tls-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const first = loadOrCreateTls(dir, '192.168.1.25');
    const ca = readFileSync(join(dir, 'tls-ca.crt'));
    const firstCert = new X509Certificate(first.cert);
    assert.ok(firstCert.checkIP('192.168.1.25'));
    assert.ok(firstCert.checkIP('127.0.0.1'));
    assert.ok(firstCert.verify(new X509Certificate(ca).publicKey));
    assert.equal(statSync(join(dir, 'tls-ca.key')).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, 'tls.key')).mode & 0o777, 0o600);
    assert.deepEqual(loadOrCreateTls(dir, '192.168.1.25'), first);

    const changed = loadOrCreateTls(dir, 'notes.local');
    const changedCert = new X509Certificate(changed.cert);
    assert.ok(changedCert.checkHost('notes.local'));
    assert.equal(changedCert.checkIP('192.168.1.25'), undefined);
    assert.ok(changedCert.verify(new X509Certificate(ca).publicKey));
    assert.deepEqual(readFileSync(join(dir, 'tls-ca.crt')), ca);
  });

  it('rejects malformed addresses and incomplete CA files', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'sheafly-tls-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    assert.throws(() => loadOrCreateTls(dir, 'host:3000'), /TLS_HOST/);
    assert.throws(() => loadOrCreateTls(dir, 'host,IP:127.0.0.1'), /TLS_HOST/);
    assert.throws(() => loadOrCreateTls(dir, '999.168.1.1'), /TLS_HOST/);
    writeFileSync(join(dir, 'tls-ca.crt'), 'incomplete');
    assert.throws(() => loadOrCreateTls(dir, 'localhost'), /CA key or certificate is missing/);
  });

  it('recovers a CA interrupted between publishing its key and certificate', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'sheafly-tls-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const first = loadOrCreateTls(dir, 'localhost');
    const caPath = join(dir, 'tls-ca.crt');
    const ca = readFileSync(caPath);
    unlinkSync(caPath);
    assert.deepEqual(loadOrCreateTls(dir, 'localhost'), first);
    assert.deepEqual(readFileSync(caPath), ca);

    const caKey = join(dir, 'tls-ca.key');
    const legacyKey = createPrivateKey(readFileSync(caKey)).export({
      type: 'pkcs8',
      format: 'pem',
    });
    writeFileSync(caKey, legacyKey, { mode: 0o600 });
    assert.deepEqual(loadOrCreateTls(dir, 'localhost'), first);
    unlinkSync(caPath);
    assert.throws(() => loadOrCreateTls(dir, 'localhost'), /Restore it from backup/);
    assert.throws(() => readFileSync(caPath), /ENOENT/);
  });

  it('serializes concurrent generation and releases its lock when a process is killed', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'sheafly-tls-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const script = `
      import { loadOrCreateTls } from ${JSON.stringify(new URL('../src/tls.ts', import.meta.url).href)};
      import { createHash } from 'node:crypto';
      const { cert } = loadOrCreateTls(process.argv[1], 'localhost');
      console.log(createHash('sha256').update(cert).digest('hex'));
    `;
    const run = promisify(execFile);
    const [first, second] = await Promise.all([
      run(process.execPath, ['--input-type=module', '-e', script, dir]),
      run(process.execPath, ['--input-type=module', '-e', script, dir]),
    ]);
    assert.equal(first.stdout, second.stdout);

    const child = spawn(process.execPath, [
      '--input-type=module',
      '-e',
      `import { DatabaseSync } from 'node:sqlite';
       const db = new DatabaseSync(process.argv[1]);
       db.exec('BEGIN IMMEDIATE');
       console.log('locked');
       setInterval(() => {}, 1000);`,
      join(dir, '.tls-lock.db'),
    ]);
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    });
    const exited = once(child, 'exit');
    assert.equal((await once(child.stdout, 'data'))[0].toString().trim(), 'locked');
    child.kill('SIGKILL');
    await exited;
    writeFileSync(join(dir, '.tls-generation.lock'), 'stale');
    assert.ok(loadOrCreateTls(dir, 'localhost').cert);
  });

  it('reloads a renewed certificate without restarting and retries failures', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'sheafly-tls-'));
    const server = createServer(loadOrCreateTls(dir, 'localhost'), (_req, res) => res.end('ok'));
    t.after(async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      rmSync(dir, { recursive: true, force: true });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const ca = readFileSync(join(dir, 'tls-ca.crt'));
    const fingerprint = () =>
      new Promise<string>((resolve, reject) => {
        const req = request(
          { hostname: '127.0.0.1', port: address.port, ca, agent: false },
          (res) => {
            assert.ok(res.socket instanceof TLSSocket);
            const cert = res.socket.getPeerCertificate();
            res.resume();
            res.on('end', () => resolve(cert.fingerprint256));
          },
        );
        req.on('error', reject);
        req.end();
      });
    const first = await fingerprint();
    const errors: unknown[] = [];
    t.mock.timers.enable({ apis: ['setInterval'] });
    const stop = scheduleTlsRenewal(server, dir, 'localhost', (error) => errors.push(error));
    const keyPath = join(dir, 'tls-ca.key');
    const key = readFileSync(keyPath);
    unlinkSync(keyPath);
    t.mock.timers.tick(24 * 60 * 60 * 1000);
    assert.equal(errors.length, 1);
    assert.equal(await fingerprint(), first);
    writeFileSync(keyPath, key, { mode: 0o600 });
    const csr = join(dir, 'short-lived.csr');
    const extensions = join(dir, 'short-lived.cnf');
    writeFileSync(extensions, 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
    execFileSync('openssl', [
      'req',
      '-new',
      '-key',
      join(dir, 'tls.key'),
      '-subj',
      '/CN=Sheafly',
      '-out',
      csr,
    ]);
    execFileSync(
      'openssl',
      [
        'x509',
        '-req',
        '-in',
        csr,
        '-CA',
        join(dir, 'tls-ca.crt'),
        '-CAkey',
        keyPath,
        '-set_serial',
        '123',
        '-days',
        '1',
        '-extfile',
        extensions,
        '-out',
        join(dir, 'tls.crt'),
      ],
      { stdio: 'pipe' },
    );
    t.mock.timers.tick(24 * 60 * 60 * 1000);
    stop();
    unlinkSync(keyPath);
    t.mock.timers.tick(24 * 60 * 60 * 1000);
    assert.equal(errors.length, 1);
    t.mock.timers.reset();
    assert.notEqual(await fingerprint(), first);
  });

  it('serves signup and note sync over HTTPS trusted by the generated CA', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'sheafly-tls-'));
    const db = openDb(':memory:');
    const app = buildApp({
      db,
      secret: 'a-test-secret-long-enough-for-better-auth',
      allowSignup: true,
      https: loadOrCreateTls(dir, '127.0.0.1'),
    });
    t.after(async () => {
      await app.close();
      db.raw.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const ca = readFileSync(join(dir, 'tls-ca.crt'));
    function post(path: string, payload: object, headers: Record<string, string> = {}) {
      return new Promise<{ status: number | undefined; body: string; cookie?: string }>(
        (resolve, reject) => {
          const req = request(
            `${origin}${path}`,
            {
              method: 'POST',
              ca,
              headers: { 'content-type': 'application/json', origin, ...headers },
            },
            (res) => {
              let body = '';
              res.setEncoding('utf8');
              res.on('data', (chunk: string) => (body += chunk));
              res.on('end', () =>
                resolve({ status: res.statusCode, body, cookie: res.headers['set-cookie']?.[0] }),
              );
            },
          );
          req.on('error', reject);
          req.end(JSON.stringify(payload));
        },
      );
    }

    const signup = await post('/api/auth/signup', {
      email: 'tls@example.com',
      password: 'password123',
    });
    assert.equal(signup.status, 200, signup.body);
    assert.match(signup.cookie ?? '', /;\s*Secure/i);
    const user = (JSON.parse(signup.body) as { user: { id: string } }).user;
    assert.ok(signup.cookie);
    const result = await post(
      '/api/sync',
      { since: 0, clientId: 'tls-test', changes: [note('tls-note', 1)] },
      { cookie: signup.cookie.split(';')[0], 'x-sheafly-user': user.id },
    );
    assert.equal(result.status, 200, result.body);
    assert.equal(db.changesSince(user.id, 0, 10)[0].id, 'tls-note');
  });
});
