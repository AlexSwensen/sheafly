import { describe, expect, it } from 'vitest';
import { claimLocalOwnership, db, getMeta, noteTitle, setMeta, stripLocal } from './db';
import { makeNote } from '../test/factories';

describe('noteTitle', () => {
  it('returns the trimmed title', () => {
    expect(noteTitle({ title: '  Plans  ' })).toBe('Plans');
  });

  it('falls back to "Untitled" for blank titles', () => {
    expect(noteTitle({ title: '' })).toBe('Untitled');
    expect(noteTitle({ title: '   ' })).toBe('Untitled');
  });
});

describe('stripLocal', () => {
  it('removes the local-only dirty flag and keeps everything else', () => {
    const local = makeNote({ dirty: 1, title: 'Keep me' });
    const { dirty: _dirty, ...expected } = local;
    expect(stripLocal(local)).toEqual(expected);
    expect(stripLocal(local)).not.toHaveProperty('dirty');
  });
});

describe('meta store', () => {
  it('returns undefined for unknown keys', async () => {
    expect(await getMeta('missing')).toBeUndefined();
  });

  describe('local ownership', () => {
    it('atomically permits only one account to claim an unowned database', async () => {
      const results = await Promise.all([claimLocalOwnership('one'), claimLocalOwnership('two')]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(['one', 'two']).toContain(await getMeta('owner'));
    });

    it('preserves dirty notes and clears the cursor when adopting confirmed ownerless data', async () => {
      await db.notes.add(makeNote({ id: 'dirty', dirty: 1 }));
      await setMeta('seq', 123);
      expect(await claimLocalOwnership('one')).toBe(false);
      expect(await claimLocalOwnership('one', undefined, true)).toBe(true);
      expect(await getMeta('seq')).toBeUndefined();
      expect((await db.notes.get('dirty'))?.dirty).toBe(1);
      expect(await claimLocalOwnership('two')).toBe(false);
    });
  });

  it('round-trips and overwrites values', async () => {
    await setMeta('seq', 5);
    expect(await getMeta<number>('seq')).toBe(5);
    await setMeta('seq', 9);
    expect(await getMeta<number>('seq')).toBe(9);
    expect(await db.meta.count()).toBe(1);
  });
});
