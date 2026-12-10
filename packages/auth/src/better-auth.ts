import type { Db } from '@sheafly/db';
import { randomUUID } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { user, session, account, verification } from '@sheafly/db/schema';
import { verifyLegacyPassword } from './legacy.ts';
import type { AuthProvider } from './provider.ts';

interface LegacyUser {
  id: string;
  password_hash: string | null;
  auth_email: string;
}

const retiredHash = 'retired';
const emailPattern = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
const authPaths: Record<string, string> = {
  '/api/auth/signup': '/api/auth/sign-up/email',
  '/api/auth/login': '/api/auth/sign-in/email',
  '/api/auth/logout': '/api/auth/sign-out',
  '/api/auth/profile': '/api/auth/update-user',
  '/api/auth/change-password': '/api/auth/change-password',
};

function migrateUsers(db: Db, allowSignup: boolean) {
  db.raw.exec('BEGIN IMMEDIATE');
  try {
    db.raw
      .prepare(
        "INSERT INTO meta (key, value) VALUES ('auth.signup.disabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(allowSignup ? '0' : '1');
    const done = db.raw.prepare("SELECT value FROM meta WHERE key = 'auth.migrated'").get();
    if (!done) {
      db.raw.exec(`
        INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
        SELECT id, email, 'legacy-' || lower(hex(id)) || '@sheafly.invalid', 0, created_at, created_at FROM users;
        INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at)
        SELECT 'legacy:' || id, id, 'credential', id, password_hash, created_at, created_at FROM users;
        INSERT INTO meta (key, value) VALUES ('auth.migrated', '1');
      `);
    }
    db.raw.exec('COMMIT');
  } catch (error) {
    db.raw.exec('ROLLBACK');
    throw error;
  }
}

export function createAuthProvider(options: {
  db: Db;
  secret: string;
  allowSignup: boolean;
}): AuthProvider {
  const { db, secret, allowSignup } = options;
  migrateUsers(db, allowSignup);

  const makeAuth = (secure: boolean) =>
    betterAuth({
      secret,
      database: drizzleAdapter(db.drizzle, {
        provider: 'sqlite',
        schema: { user, session, account, verification },
      }),
      emailAndPassword: {
        enabled: true,
        maxPasswordLength: 256,
        password: {
          hash: hashPassword,
          verify: ({ password, hash }) =>
            hash.startsWith('scrypt$')
              ? verifyLegacyPassword(password, hash)
              : verifyPassword({ password, hash }),
        },
      },
      advanced: {
        useSecureCookies: secure,
        ipAddress: { ipAddressHeaders: ['x-sheafly-client-ip'] },
      },
      session: { expiresIn: 90 * 24 * 60 * 60, disableSessionRefresh: true },
      rateLimit: { enabled: true },
    });

  const httpAuth = makeAuth(false);
  const httpsAuth = makeAuth(true);
  const forRequest = (request: Request) =>
    new URL(request.url).protocol === 'https:' ? httpsAuth : httpAuth;
  const signupOpen = () => allowSignup || db.userCount() === 0;

  function userByEmail(email: string): LegacyUser | undefined {
    return db.raw
      .prepare(
        "SELECT users.id, account.password AS password_hash, user.email AS auth_email FROM users JOIN user ON user.id = users.id JOIN account ON account.user_id = user.id AND account.account_id = user.id AND account.provider_id = 'credential' WHERE users.email = ?",
      )
      .get(email) as LegacyUser | undefined;
  }

  const provider: AuthProvider = {
    signupOpen: () => db.exclusive(signupOpen),
    async getSession(request) {
      const current = await forRequest(request).api.getSession({ headers: request.headers });
      if (!current) return null;
      const existing = db.userById(current.user.id);
      if (!existing) throw new Error('Authenticated user has no corresponding notes owner');
      return {
        id: current.session.id,
        user: { id: existing.id, email: existing.email, name: current.user.name },
        expiresAt: current.session.expiresAt.getTime(),
      };
    },
    async handle(request, ip) {
      const path = new URL(request.url).pathname;
      if (request.method !== 'POST' || !Object.hasOwn(authPaths, path))
        return Response.json({ error: 'Not found' }, { status: 404 });

      const settings = path === '/api/auth/profile' || path === '/api/auth/change-password';
      if (settings) {
        const current = await provider.getSession(request);
        if (!current) return Response.json({ error: 'Unauthorized' }, { status: 401 });
        if (request.headers.get('x-sheafly-user') !== current.user.id)
          return Response.json(
            { error: 'This workspace session has changed. Reload before updating settings.' },
            { status: 409 },
          );
      }

      const headers = new Headers(request.headers);
      headers.set('x-sheafly-client-ip', ip);
      let payload: Record<string, unknown> = {};
      let existing: LegacyUser | undefined;
      if (path !== '/api/auth/logout') {
        const body: unknown = await request.json();
        if (body && typeof body === 'object' && !Array.isArray(body))
          payload = body as Record<string, unknown>;
        const { email, password } = payload;
        if (path === '/api/auth/signup' && !signupOpen())
          return Response.json({ error: 'Sign-ups are disabled on this server' }, { status: 403 });
        if (path === '/api/auth/signup') {
          if (typeof email !== 'string' || email.length > 254 || !emailPattern.test(email))
            return Response.json({ error: 'Enter a valid email' }, { status: 400 });
          if (typeof password !== 'string' || password.length < 8 || password.length > 256)
            return Response.json(
              { error: 'Password must be at least 8 characters' },
              { status: 400 },
            );
          if (db.userByEmail(email))
            return Response.json(
              { error: 'An account with that email already exists' },
              { status: 409 },
            );
          payload = { email, password, name: email };
        } else if (path === '/api/auth/login') {
          if (typeof email !== 'string' || typeof password !== 'string')
            return Response.json({ error: 'Email and password required' }, { status: 400 });
          existing = userByEmail(email.trim());
          let authEmail = existing?.auth_email;
          if (!authEmail) {
            do {
              authEmail = `missing-${randomUUID()}@sheafly.invalid`;
            } while (db.raw.prepare('SELECT 1 FROM user WHERE email = ?').get(authEmail));
          }
          payload = { email: authEmail, password };
        } else if (path === '/api/auth/profile') {
          const name = typeof payload.name === 'string' ? payload.name.trim() : '';
          if (!name || name.length > 100)
            return Response.json(
              { error: 'Display name must be between 1 and 100 characters' },
              { status: 400 },
            );
          payload = { name };
        } else {
          const { currentPassword, newPassword } = payload;
          if (
            typeof currentPassword !== 'string' ||
            !currentPassword.length ||
            currentPassword.length > 256
          )
            return Response.json({ error: 'Enter your current password' }, { status: 400 });
          if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 256)
            return Response.json(
              { error: 'New password must be between 8 and 256 characters' },
              { status: 400 },
            );
          payload = { currentPassword, newPassword, revokeOtherSessions: false };
        }
      }

      const url = new URL(request.url);
      url.pathname = authPaths[path]!;
      const response = await forRequest(request).handler(
        new Request(url, { method: 'POST', headers, body: JSON.stringify(payload) }),
      );
      if (!response.ok) {
        const data = (await response.json()) as { message?: string; code?: string };
        return Response.json(
          {
            error:
              path === '/api/auth/login' && response.status === 401
                ? 'Invalid email or password'
                : path === '/api/auth/change-password' && data.code === 'INVALID_PASSWORD'
                  ? 'Current password is incorrect'
                  : (data.message ?? 'Authentication failed'),
          },
          { status: response.status, headers: response.headers },
        );
      }
      if (path === '/api/auth/logout') return response;
      if (path === '/api/auth/change-password')
        return Response.json({ success: true }, { headers: response.headers });
      if (path === '/api/auth/profile') {
        const current = await provider.getSession(request);
        if (!current) throw new Error('Session disappeared after updating profile');
        return Response.json({ user: current.user }, { headers: response.headers });
      }

      const result = (await response.json()) as { user: { id: string; name: string } };
      const user = db.userById(result.user.id);
      if (!user) throw new Error('Authenticated user has no corresponding notes owner');
      if (existing?.password_hash?.startsWith('scrypt$')) {
        const password = payload.password;
        if (typeof password !== 'string') throw new Error('Missing password during migration');
        const nativeHash = await hashPassword(password);
        db.raw.exec('BEGIN IMMEDIATE');
        try {
          db.raw
            .prepare(
              "UPDATE account SET password = ?, updated_at = ? WHERE user_id = ? AND provider_id = 'credential' AND password = ?",
            )
            .run(nativeHash, Date.now(), existing.id, existing.password_hash);
          db.raw
            .prepare('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?')
            .run(retiredHash, existing.id, existing.password_hash);
          db.raw.exec('COMMIT');
        } catch (error) {
          db.raw.exec('ROLLBACK');
          throw error;
        }
      }
      return Response.json(
        { user: { id: user.id, email: user.email, name: result.user.name } },
        { headers: response.headers },
      );
    },
  };
  return {
    ...provider,
    getSession(request) {
      return db.exclusive(() => provider.getSession(request));
    },
    async handle(request, ip) {
      return db.exclusive(async () => {
        if (new URL(request.url).pathname !== '/api/auth/signup')
          return provider.handle(request, ip);
        db.raw.exec('BEGIN IMMEDIATE');
        try {
          const response = await provider.handle(request, ip);
          db.raw.exec(response.ok ? 'COMMIT' : 'ROLLBACK');
          return response;
        } catch (error) {
          db.raw.exec('ROLLBACK');
          throw error;
        }
      });
    },
  };
}
