import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, note, signup, sync } from './helpers.ts';

const settingsPaths = ['/api/auth/profile', '/api/auth/change-password'];

const post = (app: ReturnType<typeof makeApp>, url: string, payload: unknown) =>
  app.inject({ method: 'POST', url, payload: payload as object });

describe('GET /api/config', () => {
  it('reports sign-ups as open when allowed', async () => {
    const app = makeApp();
    assert.deepEqual((await app.inject({ url: '/api/config' })).json(), { allowSignup: true });
  });

  it('keeps sign-up open for the very first account even when disabled', async () => {
    const app = makeApp({ allowSignup: false });
    assert.deepEqual((await app.inject({ url: '/api/config' })).json(), { allowSignup: true });
    await signup(app);
    assert.deepEqual((await app.inject({ url: '/api/config' })).json(), { allowSignup: false });
  });
});

describe('POST /api/auth/signup', () => {
  it('returns a working session cookie and the public user', async () => {
    const app = makeApp();
    const res = await post(app, '/api/auth/signup', {
      email: 'new@example.com',
      password: 'password123',
    });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.user.email, 'new@example.com');
    assert.equal(body.user.passwordHash, undefined);

    const me = await app.inject({
      url: '/api/me',
      headers: { cookie: (res.headers['set-cookie'] as string[])[0].split(';')[0] },
    });
    assert.deepEqual(me.json(), body.user);
  });

  for (const [label, payload] of [
    ['missing body', undefined],
    ['missing email', { password: 'password123' }],
    ['non-string email', { email: 42, password: 'password123' }],
    ['email without domain', { email: 'nobody@', password: 'password123' }],
    ['email with spaces', { email: 'a b@example.com', password: 'password123' }],
    ['overlong email', { email: `${'a'.repeat(250)}@example.com`, password: 'password123' }],
    ['regex stress input', { email: `!@!.${'!.'.repeat(10000)}`, password: 'password123' }],
  ] as const) {
    it(`rejects an invalid email (${label})`, async () => {
      const res = await post(makeApp(), '/api/auth/signup', payload);
      assert.equal(res.statusCode, 400);
      assert.equal(res.json().error, 'Enter a valid email');
    });
  }

  for (const [label, password] of [
    ['too short', 'short'],
    ['too long', 'x'.repeat(257)],
    ['not a string', 12345678],
  ] as const) {
    it(`rejects a password that is ${label}`, async () => {
      const res = await post(makeApp(), '/api/auth/signup', { email: 'a@example.com', password });
      assert.equal(res.statusCode, 400);
      assert.match(res.json().error, /at least 8/);
    });
  }

  it('rejects duplicate emails regardless of case', async () => {
    const app = makeApp();
    await signup(app, 'a@example.com');
    const res = await post(app, '/api/auth/signup', {
      email: 'A@EXAMPLE.COM',
      password: 'password123',
    });
    assert.equal(res.statusCode, 409);
  });

  it('is closed after the first account when sign-ups are disabled', async () => {
    const app = makeApp({ allowSignup: false });
    await signup(app);
    const res = await post(app, '/api/auth/signup', {
      email: 'b@example.com',
      password: 'password123',
    });
    assert.equal(res.statusCode, 403);
  });
});

describe('POST /api/auth/login', () => {
  it('logs in with the right password, case-insensitive email and surrounding spaces', async () => {
    const app = makeApp();
    await signup(app, 'a@example.com');
    const res = await post(app, '/api/auth/login', {
      email: '  A@Example.com ',
      password: 'password123',
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().user.email, 'a@example.com');
  });

  it('gives the same error for unknown users and wrong passwords', async () => {
    const app = makeApp();
    await signup(app);
    const wrong = await post(app, '/api/auth/login', {
      email: 'a@example.com',
      password: 'nope-nope',
    });
    const unknown = await post(app, '/api/auth/login', {
      email: 'who@example.com',
      password: 'password123',
    });
    assert.equal(wrong.statusCode, 401);
    assert.equal(unknown.statusCode, 401);
    assert.equal(wrong.json().error, unknown.json().error);
  });

  it('requires both fields', async () => {
    const app = makeApp();
    assert.equal((await post(app, '/api/auth/login', { email: 'a@example.com' })).statusCode, 400);
    assert.equal((await post(app, '/api/auth/login', {})).statusCode, 400);
  });

  it('rate limits repeated attempts from one IP', async () => {
    const app = makeApp();
    for (let i = 0; i < 3; i++) {
      assert.equal(
        (await post(app, '/api/auth/login', { email: 'x@example.com', password: 'wrong' }))
          .statusCode,
        401,
      );
    }
    const res = await post(app, '/api/auth/login', { email: 'x@example.com', password: 'wrong' });
    assert.equal(res.statusCode, 429);
  });

  it('rate limits invalid requests before authentication validation', async () => {
    const app = makeApp();
    for (let i = 0; i < 20; i++) {
      assert.equal((await post(app, '/api/auth/login', {})).statusCode, 400);
    }
    assert.equal((await post(app, '/api/auth/login', {})).statusCode, 429);
  });
});

describe('GET /api/me', () => {
  it('prevents caching authenticated and unauthorized responses', async () => {
    const app = makeApp();
    const cookie = await signup(app);
    for (const headers of [{ cookie }, {}]) {
      const res = await app.inject({ url: '/api/me', headers });
      assert.equal(res.statusCode, 'cookie' in headers ? 200 : 401);
      assert.equal(res.headers['cache-control'], 'no-store');
    }
  });

  it('requires a bearer token', async () => {
    const app = makeApp();
    for (const authorization of [undefined, 'Token abc', 'Bearer ', 'Bearer forged.token']) {
      const res = await app.inject({
        url: '/api/me',
        headers: authorization ? { authorization } : {},
      });
      assert.equal(res.statusCode, 401, String(authorization));
    }
  });

  it("rejects a valid token for a user that doesn't exist", async () => {
    const other = makeApp({ secret: 'shared' });
    const token = await signup(other);
    const res = await makeApp({ secret: 'shared' }).inject({
      url: '/api/me',
      headers: { cookie: token },
    });
    assert.equal(res.statusCode, 401);
  });
});

describe('account settings', () => {
  it('updates only the current account display name and returns the public profile', async () => {
    const app = makeApp();
    const cookie = await signup(app);
    const otherCookie = await signup(app, 'other@example.com');
    const me = (await app.inject({ url: '/api/me', headers: { cookie } })).json();
    const headers = { cookie, 'x-sheafly-user': me.id, origin: 'http://localhost' };
    const saved = await app.inject({
      method: 'POST',
      url: '/api/auth/profile',
      headers,
      payload: {
        name: '  Ada Lovelace  ',
        email: 'changed@example.com',
        id: 'someone-else',
        image: 'ignored',
      },
    });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.deepEqual(saved.json(), { user: { ...me, name: 'Ada Lovelace' } });
    assert.deepEqual((await app.inject({ url: '/api/me', headers })).json(), saved.json().user);
    assert.equal(
      (await app.inject({ url: '/api/me', headers: { cookie: otherCookie } })).json().name,
      'other@example.com',
    );
    const login = await post(app, '/api/auth/login', { email: me.email, password: 'password123' });
    assert.deepEqual(login.json().user, saved.json().user);
    for (const name of ['', ' \t ', 'a'.repeat(101), 42, null]) {
      const invalid = await app.inject({
        method: 'POST',
        url: '/api/auth/profile',
        headers,
        payload: { name },
      });
      assert.equal(invalid.statusCode, 400, invalid.body);
    }
    const boundary = await app.inject({
      method: 'POST',
      url: '/api/auth/profile',
      headers,
      payload: { name: 'a'.repeat(100) },
    });
    assert.equal(boundary.statusCode, 200, boundary.body);
    await app.close();
  });

  it('verifies the current password, enforces bounds and preserves sessions and notes', async () => {
    const app = makeApp();
    const cookie = await signup(app);
    const login = await post(app, '/api/auth/login', {
      email: 'a@example.com',
      password: 'password123',
    });
    const otherCookie = (login.headers['set-cookie'] as string[])[0].split(';')[0];
    const me = (await app.inject({ url: '/api/me', headers: { cookie } })).json();
    const headers = { cookie, 'x-sheafly-user': me.id, origin: 'http://localhost' };
    await sync(app, cookie, { since: 0, changes: [note('preserved', 1)] });
    for (const newPassword of ['short', 'x'.repeat(257), 12345678]) {
      const invalid = await app.inject({
        method: 'POST',
        url: '/api/auth/change-password',
        headers,
        payload: { currentPassword: 'password123', newPassword },
      });
      assert.equal(invalid.statusCode, 400, invalid.body);
    }
    const wrong = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers,
      payload: { currentPassword: 'incorrect', newPassword: 'replacement123' },
    });
    assert.equal(wrong.statusCode, 400);
    assert.equal(wrong.json().error, 'Current password is incorrect');
    const saved = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers,
      payload: {
        currentPassword: 'password123',
        newPassword: 'replacement123',
        revokeOtherSessions: true,
      },
    });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.deepEqual(saved.json(), { success: true });
    assert.equal(
      (await post(app, '/api/auth/login', { email: me.email, password: 'password123' })).statusCode,
      401,
    );
    assert.equal(
      (await post(app, '/api/auth/login', { email: me.email, password: 'replacement123' }))
        .statusCode,
      200,
    );
    for (const sessionCookie of [cookie, otherCookie]) {
      const result = await sync(app, sessionCookie, { since: 0, changes: [] });
      assert.equal(result.statusCode, 200, result.body);
      assert.deepEqual(
        result.json().changes.map((n: { id: string }) => n.id),
        ['preserved'],
      );
    }
    await app.close();
  });

  it('rejects unauthenticated, stale-account, cross-origin and remote HTTP settings requests', async () => {
    const app = makeApp();
    const cookie = await signup(app);
    for (const url of settingsPaths) {
      for (const [headers, expected] of [
        [{}, 401],
        [{ cookie }, 409],
        [{ cookie, 'x-sheafly-user': 'different' }, 409],
        [{ cookie, origin: 'https://other.example' }, 403],
        [{ cookie, host: 'remote.example' }, 403],
      ] as const) {
        const result = await app.inject({ method: 'POST', url, headers, payload: {} });
        assert.equal(result.statusCode, expected, result.body);
      }
    }
    await app.close();
  });

  it('rate limits repeated settings submissions', async () => {
    const app = makeApp();
    for (const url of settingsPaths) {
      for (let i = 0; i < 20; i++) assert.equal((await post(app, url, {})).statusCode, 401);
      assert.equal((await post(app, url, {})).statusCode, 429);
    }
    await app.close();
  });
});

describe('cookie session protections', () => {
  it('revokes the session on logout', async () => {
    const app = makeApp();
    const cookie = await signup(app);
    const logout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie, origin: 'http://localhost' },
      payload: {},
    });
    assert.equal(logout.statusCode, 200);
    assert.equal((await app.inject({ url: '/api/me', headers: { cookie } })).statusCode, 401);
  });

  it('rejects cross-origin writes and mismatched local owners', async () => {
    const app = makeApp();
    const cookie = await signup(app);
    const crossOrigin = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { cookie, origin: 'https://attacker.example' },
      payload: { changes: [] },
    });
    assert.equal(crossOrigin.statusCode, 403);
    const mismatch = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { cookie, 'x-sheafly-user': 'different-user' },
      payload: { changes: [] },
    });
    assert.equal(mismatch.statusCode, 409);
    const missing = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { cookie },
      payload: { changes: [] },
    });
    assert.equal(missing.statusCode, 409);
  });

  it('rejects remote HTTP even with a forged localhost host header', async () => {
    const app = makeApp();
    for (const host of ['notes.example.com', 'localhost']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: '192.0.2.1',
        headers: { host },
        payload: { email: 'a@example.com', password: 'password123' },
      });

      assert.equal(response.statusCode, 403);
    }
  });

  it('rejects normalized protected routes over remote HTTP', async () => {
    const app = makeApp();
    const cookie = await signup(app);
    const owner = (await app.inject({ url: '/api/me', headers: { cookie } })).json().id;
    for (const [method, url] of [
      ['GET', '/api/%6de'],
      ['POST', '/api/%73ync'],
      ['POST', '/api/%61uth/logout'],
    ] as const) {
      const response = await app.inject({
        method,
        url,
        remoteAddress: '192.0.2.1',
        headers: { host: 'notes.example.com', cookie, 'x-sheafly-user': owner },
        ...(method === 'POST' ? { payload: { changes: [] } } : {}),
      });
      assert.equal(response.statusCode, 403, url);
    }
    const local = await app.inject({
      method: 'POST',
      url: '/api/%73ync',
      headers: { cookie, 'x-sheafly-user': owner },
      payload: { changes: [] },
    });
    assert.equal(local.statusCode, 200);
    const login = await app.inject({
      method: 'POST',
      url: '/api/%61uth/login',
      payload: { email: 'a@example.com', password: 'password123' },
    });
    assert.equal(login.statusCode, 200);
  });

  it('marks HTTPS cookies secure behind a trusted proxy', async () => {
    const app = makeApp({ trustProxy: true });
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: {
        host: 'localhost:3000',
        'x-forwarded-host': 'notes.example.com',
        'x-forwarded-proto': 'https',
        origin: 'https://notes.example.com',
      },
      payload: { email: 'secure@example.com', password: 'password123' },
    });
    assert.equal(response.statusCode, 200, response.body);
    const cookie = (response.headers['set-cookie'] as string[])[0];
    assert.match(cookie, /^__Secure-/);
    assert.match(cookie, /;\s*Secure/i);
    assert.equal(
      (
        await app.inject({
          url: '/api/me',
          headers: {
            host: 'localhost:3000',
            'x-forwarded-host': 'notes.example.com',
            'x-forwarded-proto': 'https',
            cookie: cookie.split(';')[0],
          },
        })
      ).statusCode,
      200,
    );
  });

  it('allows only one simultaneous first signup when signup is disabled', async () => {
    const app = makeApp({ allowSignup: false });
    const responses = await Promise.all(
      ['one@example.com', 'two@example.com'].map((email) =>
        post(app, '/api/auth/signup', { email, password: 'password123' }),
      ),
    );
    assert.deepEqual(responses.map((r) => r.statusCode).sort(), [200, 403]);
  });
});

describe('GET /api/health', () => {
  it('responds ok with the version', async () => {
    assert.deepEqual((await makeApp({ version: '1.2.3' }).inject({ url: '/api/health' })).json(), {
      ok: true,
      version: '1.2.3',
    });
  });

  it("reports 'dev' when no version is set", async () => {
    assert.equal((await makeApp().inject({ url: '/api/health' })).json().version, 'dev');
  });
});
