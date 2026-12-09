import Dexie, { type EntityTable } from 'dexie';
import type { JSONContent } from '@tiptap/react';
import type { Note as SharedNote } from '@sheafly/shared';

/** A note whose content is a TipTap editor document. */
export type Note = SharedNote<JSONContent | null>;

/** Local record: `dirty` = 1 when it has changes not yet pushed to the server. */
export interface LocalNote extends Note {
  dirty: 0 | 1;
}

interface Meta {
  key: string;
  value: unknown;
}

export const db = new Dexie('notes-app') as Dexie & {
  notes: EntityTable<LocalNote, 'id'>;
  meta: EntityTable<Meta, 'key'>;
};

db.version(1).stores({
  notes: 'id, parentId, dirty, updatedAt',
  meta: 'key',
});

/** Deletes the local database. The session is kept, so notes re-download on the next sync. */
export async function resetLocalData() {
  db.close();
  await Dexie.delete(db.name);
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await db.meta.get(key))?.value as T | undefined;
}

export async function setMeta(key: string, value: unknown) {
  await db.meta.put({ key, value });
}

export async function localOwnership() {
  return db.transaction('r', db.notes, db.meta, async () => ({
    ownerId: await getMeta<string>('owner'),
    hasData: (await db.notes.count()) > 0 || !!(await getMeta<number>('seq')),
  }));
}

export async function claimLocalOwnership(
  ownerId: string,
  previousOwnerId?: string,
  confirmedUnknownOwner = false,
) {
  return db.transaction('rw', db.notes, db.meta, async () => {
    const storedOwner = await getMeta<string>('owner');
    if (
      (storedOwner && storedOwner !== ownerId) ||
      (previousOwnerId && previousOwnerId !== ownerId)
    )
      return false;
    if (
      !storedOwner &&
      !previousOwnerId &&
      !confirmedUnknownOwner &&
      ((await db.notes.count()) > 0 || !!(await getMeta<number>('seq')))
    )
      return false;
    if (!storedOwner && !previousOwnerId) await db.meta.delete('seq');
    await setMeta('owner', ownerId);
    return true;
  });
}

export const noteTitle = (n: Pick<Note, 'title'>) => n.title.trim() || 'Untitled';

export function stripLocal(n: LocalNote): Note {
  const { dirty: _dirty, ...note } = n;
  return note;
}
