import { execFileSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, randomBytes, X509Certificate } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';

function addressType(address: string): 'IP' | 'DNS' {
  if (isIP(address)) return 'IP';
  if (
    !/^[0-9.]+$/.test(address) &&
    address.length <= 253 &&
    address.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))
  )
    return 'DNS';
  throw new Error('TLS_HOST must be an IP address or hostname, without a scheme or port.');
}

function openssl(args: string[]) {
  try {
    execFileSync('openssl', args, { stdio: 'pipe' });
  } catch (error) {
    throw new Error('Could not generate the local HTTPS certificate using OpenSSL.', {
      cause: error,
    });
  }
}

function keyMatches(cert: X509Certificate, key: Buffer) {
  const expected = cert.publicKey.export({ type: 'spki', format: 'der' });
  const actual = createPublicKey(createPrivateKey(key)).export({ type: 'spki', format: 'der' });
  return expected.equals(actual);
}

/** Reuses the local CA and replaces the server certificate when its address changes. */
export function loadOrCreateTls(dataDir: string, address: string) {
  const type = addressType(address);
  const caKey = join(dataDir, 'tls-ca.key');
  const caCert = join(dataDir, 'tls-ca.crt');
  const serverKey = join(dataDir, 'tls.key');
  const serverCert = join(dataDir, 'tls.crt');
  const serverHost = join(dataDir, 'tls-host');
  const lock = join(dataDir, '.tls-generation.lock');
  let fd: number;
  try {
    fd = openSync(lock, 'wx', 0o600);
  } catch (error) {
    throw new Error(
      `Could not acquire the HTTPS certificate lock at ${lock}. Check for another server instance or a stale lock.`,
      { cause: error },
    );
  }

  let temp: string | undefined;
  try {
    temp = mkdtempSync(join(dataDir, '.tls-'));
    const caKeyExists = existsSync(caKey);
    const caCertExists = existsSync(caCert);
    if (caKeyExists !== caCertExists)
      throw new Error(
        'The local HTTPS CA key or certificate is missing. Restore both from backup.',
      );
    if (!caKeyExists) {
      const key = join(temp, 'ca.key');
      const cert = join(temp, 'ca.crt');
      openssl([
        'req',
        '-x509',
        '-newkey',
        'rsa:3072',
        '-nodes',
        '-sha256',
        '-days',
        '3650',
        '-subj',
        '/CN=Sheafly Local CA',
        '-addext',
        'basicConstraints=critical,CA:TRUE',
        '-addext',
        'keyUsage=critical,keyCertSign,cRLSign',
        '-keyout',
        key,
        '-out',
        cert,
      ]);
      chmodSync(key, 0o600);
      renameSync(key, caKey);
      renameSync(cert, caCert);
    }

    const ca = new X509Certificate(readFileSync(caCert));
    if (
      !ca.ca ||
      !ca.checkIssued(ca) ||
      !ca.verify(ca.publicKey) ||
      !keyMatches(ca, readFileSync(caKey)) ||
      Date.parse(ca.validFrom) > Date.now() ||
      Date.parse(ca.validTo) <= Date.now()
    )
      throw new Error('The local HTTPS CA is invalid or expired. Restore it from backup.');

    let regenerate = true;
    if (existsSync(serverKey) && existsSync(serverCert) && existsSync(serverHost)) {
      const cert = new X509Certificate(readFileSync(serverCert));
      const matchesAddress =
        type === 'IP' ? cert.checkIP(address) !== undefined : cert.checkHost(address) !== undefined;
      regenerate =
        readFileSync(serverHost, 'utf8') !== address ||
        !matchesAddress ||
        !cert.checkIP('127.0.0.1') ||
        !cert.checkIssued(ca) ||
        !cert.verify(ca.publicKey) ||
        !keyMatches(cert, readFileSync(serverKey)) ||
        Date.parse(cert.validFrom) > Date.now() ||
        Date.parse(cert.validTo) <= Date.now() + 30 * 24 * 60 * 60 * 1000;
    }
    if (regenerate) {
      const key = join(temp, 'server.key');
      const csr = join(temp, 'server.csr');
      const cert = join(temp, 'server.crt');
      const extensions = join(temp, 'extensions.cnf');
      writeFileSync(
        extensions,
        `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1,${type}:${address}\n`,
      );
      openssl([
        'req',
        '-new',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-sha256',
        '-subj',
        '/CN=Sheafly',
        '-keyout',
        key,
        '-out',
        csr,
      ]);
      openssl([
        'x509',
        '-req',
        '-in',
        csr,
        '-CA',
        caCert,
        '-CAkey',
        caKey,
        '-set_serial',
        `0x${randomBytes(16).toString('hex')}`,
        '-days',
        '397',
        '-sha256',
        '-extfile',
        extensions,
        '-out',
        cert,
      ]);
      chmodSync(key, 0o600);
      writeFileSync(join(temp, 'host'), address);
      renameSync(key, serverKey);
      renameSync(cert, serverCert);
      renameSync(join(temp, 'host'), serverHost);
    }
    return { key: readFileSync(serverKey), cert: readFileSync(serverCert) };
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
    closeSync(fd);
    unlinkSync(lock);
  }
}
