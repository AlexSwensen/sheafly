import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, scryptSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDb } from '@sheafly/db';
import { makeApp, note, sync } from './helpers.ts';

function legacyHash(password: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64url')}$${scryptSync(password, salt, 64).toString('base64url')}`;
}

describe('legacy authentication migration', () => {
  it('migrates an existing database, preserves notes and upgrades only after a successful login', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'sheafly-auth-'));
    const file = join(dir, 'notes.db');
    const initial = readFileSync(
      new URL('../../../packages/db/drizzle/20261102192822_init/migration.sql', import.meta.url),
      'utf8',
    );
    const sqlite = new DatabaseSync(file);
    sqlite.exec(initial);
    sqlite.exec(
      'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC, name TEXT, applied_at TEXT)',
    );
    sqlite
      .prepare('INSERT INTO __drizzle_migrations (hash, created_at, name) VALUES (?, ?, ?)')
      .run(
        createHash('sha256').update(initial).digest('hex'),
        1793647702000,
        '20261102192822_init',
      );
    const oldHash = legacyHash('password123');
    sqlite
      .prepare('INSERT INTO users VALUES (?, ?, ?, ?)')
      .run('legacy-id', 'Ada@Example.c', oldHash, 1234);
    sqlite
      .prepare(
        "INSERT INTO notes (id, user_id, title, created_at, updated_at, seq) VALUES ('n1', 'legacy-id', 'kept', 1, 1, 1)",
      )
      .run();
    sqlite.close();
    const db = openDb(file);
    t.after(() => {
      db.raw.close();
      for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });
      rmdirSync(dir);
    });
    const app = makeApp({ db, allowSignup: false });
    t.after(() => app.close());
    const before = db.raw
      .prepare("SELECT password FROM account WHERE user_id = 'legacy-id'")
      .get()!;
    assert.equal(before.password, oldHash);
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          payload: { email: 'ada@example.c', password: 'wrong' },
        })
      ).statusCode,
      401,
    );
    assert.equal(db.userById('legacy-id')?.passwordHash, oldHash);
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: ' ADA@EXAMPLE.C ', password: 'password123' },
    });
    assert.equal(login.statusCode, 200, login.body);
    assert.deepEqual(login.json().user, { id: 'legacy-id', email: 'Ada@Example.c' });
    const nativeHash = db.raw
      .prepare("SELECT password FROM account WHERE user_id = 'legacy-id'")
      .get()!.password;
    assert.equal(typeof nativeHash, 'string');
    assert.notEqual(nativeHash, oldHash);
    assert.equal(db.userById('legacy-id')?.passwordHash, 'retired');
    const cookie = (login.headers['set-cookie'] as string[])[0].split(';')[0];
    const result = await sync(app, cookie, { since: 0, changes: [note('n2', 2)] });
    assert.equal(result.statusCode, 200);
    assert.deepEqual(
      result.json().changes.map((n: { id: string }) => n.id),
      ['n1', 'n2'],
    );
    const restarted = makeApp({ db, allowSignup: false });
    t.after(() => restarted.close());
    assert.equal(
      db.raw.prepare("SELECT password FROM account WHERE user_id = 'legacy-id'").get()!.password,
      nativeHash,
    );
    const second = await restarted.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'ada@example.c', password: 'password123' },
    });
    assert.equal(second.statusCode, 200, second.body);
  });

  it('creates native credentials and an owner row for new users', async () => {
    const db = openDb(':memory:');
    const app = makeApp({ db });
    const signup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'new@example.com', password: 'password123' },
    });
    assert.equal(signup.statusCode, 200, signup.body);
    const id = signup.json().user.id as string;
    const credential = db.raw.prepare('SELECT password FROM account WHERE user_id = ?').get(id)!;
    assert.equal(typeof credential.password, 'string');
    assert.doesNotMatch(credential.password as string, /^scrypt\$/);
    assert.equal(db.userById(id)?.passwordHash, 'retired');
    const cookie = (signup.headers['set-cookie'] as string[])[0].split(';')[0];
    assert.equal((await sync(app, cookie, { changes: [note('new-note', 1)] })).statusCode, 200);
    await app.close();
    db.raw.close();
  });
});
