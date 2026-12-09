import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { get } from 'node:http';
import Fastify from 'fastify';
import { openDb } from '@sheafly/db';
import { createAuthProvider } from '@sheafly/auth';
import { createSseHub } from '../src/sse.ts';
import { registerEventRoutes } from '../src/routes/events.ts';
import type { AppContext } from '../src/app.ts';
import { makeApp, note, signup, sync } from './helpers.ts';

function fakeStream(clientId: string) {
  const writes: string[] = [];
  let ended = false;
  const res = {
    write: (s: string) => writes.push(s),
    end: () => (ended = true),
  } as unknown as ServerResponse;
  return {
    stream: { res, clientId, sessionId: clientId, validate: async () => true },
    writes,
    ended: () => ended,
  };
}

describe('SSE hub', () => {
  it("notifies the user's other clients, not the one that made the change", async () => {
    const hub = createSseHub();
    const origin = fakeStream('tab-1');
    const other = fakeStream('tab-2');
    const stranger = fakeStream('tab-3');
    hub.add('u1', origin.stream);
    hub.add('u1', other.stream);
    hub.add('u2', stranger.stream);

    await hub.broadcast('u1', 'tab-1', 42);

    assert.deepEqual(origin.writes, []);
    assert.deepEqual(other.writes, ['event: change\ndata: {"seq":42}\n\n']);
    assert.deepEqual(stranger.writes, []);
  });

  it('stops notifying removed streams', async () => {
    const hub = createSseHub();
    const s = fakeStream('tab');
    const remove = hub.add('u1', s.stream);
    remove();
    await hub.broadcast('u1', 'other', 1);
    assert.deepEqual(s.writes, []);
  });

  it('does not send a notification when logout races with validation', async () => {
    const hub = createSseHub();
    const s = fakeStream('tab');
    let finish!: (valid: boolean) => void;
    s.stream.validate = () => new Promise((resolve) => (finish = resolve));
    // Model the response state after end(), as Node's ServerResponse does.
    Object.defineProperty(s.stream.res, 'writableEnded', { get: s.ended });
    hub.add('u1', s.stream);
    const broadcast = hub.broadcast('u1', 'other', 1);
    hub.closeSession('tab');
    finish(true);
    await broadcast;
    assert.deepEqual(s.writes, []);
  });

  it('ignores broadcasts for users without streams', async () => {
    await assert.doesNotReject(() => createSseHub().broadcast('nobody', 'x', 1));
  });

  it('closes every stream on shutdown', () => {
    const hub = createSseHub();
    const a = fakeStream('a');
    const b = fakeStream('b');
    hub.add('u1', a.stream);
    hub.add('u2', b.stream);
    hub.closeAll();
    assert.equal(a.ended(), true);
    assert.equal(b.ended(), true);
  });
});

/** Opens an SSE connection and collects decoded chunks until `until` matches. */
async function openStream(base: string, token: string, clientId: string) {
  const controller = new AbortController();
  const res = await fetch(`${base}/api/events?clientId=${clientId}`, {
    signal: controller.signal,
    headers: { cookie: token },
  });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let received = '';
  return {
    res,
    async waitFor(pattern: RegExp, timeoutMs = 2000) {
      const deadline = Date.now() + timeoutMs;
      while (!pattern.test(received)) {
        if (Date.now() > deadline)
          throw new Error(`Timed out waiting for ${pattern}; got ${JSON.stringify(received)}`);
        const { value, done } = await Promise.race([
          reader.read(),
          new Promise<{ value: undefined; done: true }>((r) =>
            setTimeout(() => r({ value: undefined, done: true }), deadline - Date.now()),
          ),
        ]);
        if (done && !value) continue;
        received += decoder.decode(value);
      }
      return received;
    },
    get received() {
      return received;
    },
    async waitForEnd() {
      const readUntilEnd = async () => {
        while (!(await reader.read()).done) {}
      };
      await Promise.race([
        readUntilEnd(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out waiting for stream to close')), 2000),
        ),
      ]);
    },
    close: () => controller.abort(),
  };
}

describe('GET /api/events', () => {
  it('cleans up disconnected streams, including during pending authentication', async (t) => {
    const app = Fastify();
    const db = openDb(':memory:');
    const hub = createSseHub();
    let added = 0;
    let removed = 0;
    let signalRemoved!: () => void;
    const removal = new Promise<void>((resolve) => (signalRemoved = resolve));
    const originalAdd = hub.add;
    hub.add = (...args) => {
      added++;
      const remove = originalAdd(...args);
      return () => {
        remove();
        removed++;
        signalRemoved();
      };
    };
    let finishAuth!: () => void;
    let started!: () => void;
    let disconnected!: () => void;
    const authStarted = new Promise<void>((resolve) => (started = resolve));
    const closed = new Promise<void>((resolve) => (disconnected = resolve));
    const authWait = new Promise<void>((resolve) => (finishAuth = resolve));
    const ctx: AppContext = {
      db,
      sse: hub,
      auth: {
        signupOpen: async () => true,
        handle: async () => new Response(),
        async getSession() {
          started();
          await authWait;
          return {
            id: 's1',
            user: { id: 'u1', email: 'a@example.com' },
            expiresAt: Date.now() + 60000,
          };
        },
      },
      async requireUser() {
        return null;
      },
    };
    app.addHook('onRequest', (_req, reply, done) => {
      reply.raw.once('close', disconnected);
      done();
    });
    registerEventRoutes(app, ctx);
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    t.after(async () => {
      await app.close();
      db.raw.close();
    });
    const req = get(`${base}/api/events`);
    req.on('error', () => {});
    await authStarted;
    req.destroy();
    await closed;
    finishAuth();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(added, 0);

    const stream = await openStream(base, '', 'live');
    t.after(() => stream.close());
    await stream.waitFor(/retry: 3000/);
    assert.equal(added, 1);
    stream.close();
    await removal;
    assert.equal(removed, 1);
  });

  it('rejects missing or invalid tokens', async () => {
    const app = makeApp();
    assert.equal((await app.inject({ url: '/api/events' })).statusCode, 401);
    assert.equal((await app.inject({ url: '/api/events?token=bad.token' })).statusCode, 401);
  });

  it('streams change events to other devices of the same user', async (t) => {
    const app = makeApp();
    const token = await signup(app);
    const otherToken = await signup(app, 'b@example.com');
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    t.after(() => app.close());

    const mine = await openStream(base, token, 'tab-1');
    const theirs = await openStream(base, otherToken, 'tab-9');
    t.after(() => {
      mine.close();
      theirs.close();
    });

    assert.equal(mine.res.status, 200);
    assert.equal(mine.res.headers.get('content-type'), 'text/event-stream');
    assert.equal(mine.res.headers.get('cache-control'), 'no-cache, no-transform');
    await mine.waitFor(/retry: 3000/);

    await sync(app, token, { since: 0, clientId: 'tab-2', changes: [note('a', 1)] });
    await mine.waitFor(/event: change\ndata: \{"seq":1\}/);

    // Pulls without changes and the originating tab don't trigger events.
    await sync(app, token, { since: 0, clientId: 'tab-2', changes: [] });
    await sync(app, token, { since: 0, clientId: 'tab-1', changes: [note('b', 1)] });
    await sync(app, token, { since: 0, clientId: 'tab-2', changes: [note('c', 1)] });
    const all = await mine.waitFor(/"seq":3/);
    assert.equal(all.match(/event: change/g)!.length, 2);
    assert.doesNotMatch(theirs.received, /event: change/);
  });

  it('closes only the logged-out session stream', async (t) => {
    const app = makeApp();
    const firstCookie = await signup(app);
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'a@example.com', password: 'password123' },
    });
    assert.equal(login.statusCode, 200);
    const secondCookie = (login.headers['set-cookie'] as string[])[0].split(';')[0];
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    t.after(() => app.close());
    const first = await openStream(base, firstCookie, 'first');
    const second = await openStream(base, secondCookie, 'second');
    t.after(() => {
      first.close();
      second.close();
    });
    await first.waitFor(/retry/);
    await second.waitFor(/retry/);
    const logout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: firstCookie, origin: 'http://localhost' },
      payload: {},
    });
    assert.equal(logout.statusCode, 200, logout.body);
    await first.waitForEnd();
    await sync(app, secondCookie, { changes: [note('n', 1)], clientId: 'other' });
    await second.waitFor(/event: change/);
  });

  it('does not send notifications after a session is revoked elsewhere', async (t) => {
    const db = openDb(':memory:');
    const app = makeApp({ db });
    const cookie = await signup(app);
    const sessionId = db.raw.prepare('SELECT id FROM session').get()!.id;
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    t.after(async () => {
      await app.close();
      db.raw.close();
    });
    const stream = await openStream(base, cookie, 'first');
    t.after(() => stream.close());
    await stream.waitFor(/retry/);
    db.raw.prepare('DELETE FROM session WHERE id = ?').run(sessionId);
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'a@example.com', password: 'password123' },
    });
    const otherCookie = (login.headers['set-cookie'] as string[])[0].split(';')[0];
    await sync(app, otherCookie, { changes: [note('n', 1)], clientId: 'other' });
    await stream.waitForEnd();
  });

  it('closes a stream whose session lookup fails without failing another client’s sync', async (t) => {
    const db = openDb(':memory:');
    const provider = createAuthProvider({ db, secret: 'test-secret', allowSignup: true });
    let firstCookie = '';
    let fail = false;
    let firstLookups = 0;
    let registered!: () => void;
    const registration = new Promise<void>((resolve) => (registered = resolve));
    const app = makeApp({
      db,
      auth: {
        ...provider,
        async getSession(request) {
          if (request.headers.get('cookie') === firstCookie) {
            if (fail) throw new Error('injected session lookup failure');
            if (++firstLookups === 2) registered();
          }
          return provider.getSession(request);
        },
      },
    });
    firstCookie = await signup(app);
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'a@example.com', password: 'password123' },
    });
    assert.equal(login.statusCode, 200);
    const secondCookie = (login.headers['set-cookie'] as string[])[0].split(';')[0];
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    t.after(async () => {
      await app.close();
      db.raw.close();
    });
    const first = await openStream(base, firstCookie, 'first');
    const second = await openStream(base, secondCookie, 'second');
    t.after(() => {
      first.close();
      second.close();
    });
    await first.waitFor(/retry/);
    await second.waitFor(/retry/);
    await registration;
    fail = true;
    const response = await sync(app, secondCookie, { changes: [note('n', 1)], clientId: 'other' });
    assert.equal(response.statusCode, 200, response.body);
    await first.waitForEnd();
    await second.waitFor(/event: change/);
    assert.equal(db.raw.prepare('SELECT count(*) AS count FROM notes').get()!.count, 1);
  });

  it('closes a stream when its session expires', async (t) => {
    const app = Fastify();
    const db = openDb(':memory:');
    const expiresAt = Date.now() + 300;
    const ctx: AppContext = {
      db,
      sse: createSseHub(),
      auth: {
        signupOpen: async () => true,
        handle: async () => new Response(),
        getSession: async () => ({
          id: 's1',
          user: { id: 'u1', email: 'a@example.com' },
          expiresAt,
        }),
      },
      requireUser: async () => null,
    };
    registerEventRoutes(app, ctx);
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    t.after(async () => {
      await app.close();
      db.raw.close();
    });
    const stream = await openStream(base, '', 'tab');
    t.after(() => stream.close());
    await stream.waitFor(/retry/);
    await stream.waitForEnd();
  });

  it('revalidates heartbeats and closes streams when validation fails', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const app = Fastify();
    const db = openDb(':memory:');
    let valid = true;
    const ctx: AppContext = {
      db,
      sse: createSseHub(),
      auth: {
        signupOpen: async () => true,
        handle: async () => new Response(),
        getSession: async () =>
          valid
            ? {
                id: 's1',
                user: { id: 'u1', email: 'a@example.com' },
                expiresAt: Date.now() + 60000,
              }
            : null,
      },
      requireUser: async () => null,
    };
    registerEventRoutes(app, ctx);
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    t.after(async () => {
      await app.close();
      db.raw.close();
    });
    const stream = await openStream(base, '', 'tab');
    t.after(() => stream.close());
    await stream.waitFor(/retry/);
    t.mock.timers.tick(25000);
    await stream.waitFor(/: ping/);
    valid = false;
    t.mock.timers.tick(25000);
    await stream.waitForEnd();
  });
});
