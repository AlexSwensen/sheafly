import assert from 'node:assert/strict';
import type { Note } from '@sheafly/shared';
import { openDb } from '@sheafly/db';
import { buildApp, type AppOptions } from '../src/app.ts';
import { createAuthProvider } from '@sheafly/auth';

let nextIp = 1;
export function makeApp(opts: Partial<AppOptions> = {}) {
  const options = { db: openDb(':memory:'), secret: 'test-secret', allowSignup: true, ...opts };
  const provider = opts.auth ?? createAuthProvider(options);
  const ip = `10.0.0.${nextIp++}`;
  const auth = { ...provider, handle: (request: Request) => provider.handle(request, ip) };
  return buildApp({ ...options, auth });
}

export type TestApp = ReturnType<typeof makeApp>;

export function note(id: string, updatedAt: number, extra: Partial<Note> = {}): Note {
  return {
    id,
    parentId: null,
    title: `Title ${id}`,
    icon: '',
    content: { type: 'doc' },
    text: 'hello world',
    favorite: false,
    sort: 0,
    trashed: false,
    purged: false,
    createdAt: 1,
    updatedAt,
    ...extra,
  };
}

export async function signup(app: TestApp, email = 'a@example.com', password = 'password123') {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { email, password },
  });
  assert.equal(res.statusCode, 200, res.body);
  const cookies = res.headers['set-cookie'];
  assert.ok(cookies);
  return (Array.isArray(cookies) ? cookies[0] : cookies).split(';')[0];
}

export async function sync(app: TestApp, token: string, payload: object) {
  const me = await app.inject({ url: '/api/me', headers: { cookie: token } });
  assert.equal(me.statusCode, 200, me.body);
  return app.inject({
    method: 'POST',
    url: '/api/sync',
    headers: { cookie: token, 'x-sheafly-user': me.json().id },
    payload,
  });
}
