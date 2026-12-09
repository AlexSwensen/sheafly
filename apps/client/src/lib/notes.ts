import { db, type LocalNote } from './db';
import { getMeta } from './db';
import { isCurrentSession, session, type SessionIdentity } from './api';
import { syncEngine } from './sync';
import { uuid } from './uuid';

let workspace: SessionIdentity | null = null;

export function pinWorkspace(identity: SessionIdentity) {
  workspace = identity;
}

export function reportNoteError(error: unknown) {
  alert(error instanceof Error ? error.message : String(error));
}

async function writeNotes<T>(operation: () => Promise<T>): Promise<T> {
  const identity = workspace;
  if (!identity || !isCurrentSession(identity))
    throw new Error('This workspace session has changed. Reload before editing.');
  return db.transaction('rw', db.notes, db.meta, async () => {
    const owner = await getMeta<string>('owner');
    const currentGeneration = session.generation;
    if (
      (owner && owner !== identity.userId) ||
      session.user?.id !== identity.userId ||
      (currentGeneration !== identity.generation && currentGeneration !== null)
    )
      throw new Error('This workspace session has changed. Reload before editing.');
    return operation();
  });
}

function nextTimestamp(prev?: number) {
  // Monotonic per note so last-writer-wins always favours the newest local edit.
  return Math.max(Date.now(), (prev ?? 0) + 1);
}

function siblingsOf(parentId: string | null) {
  return parentId
    ? db.notes.where('parentId').equals(parentId).toArray()
    : db.notes.filter((n) => n.parentId === null).toArray();
}

export async function createNote(
  parentId: string | null = null,
  init: Partial<LocalNote> = {},
): Promise<string> {
  const id = await writeNotes(async () => {
    const siblings = await siblingsOf(parentId);
    const now = Date.now();
    const note: LocalNote = {
      id: uuid(),
      parentId,
      title: '',
      icon: '',
      content: null,
      text: '',
      favorite: false,
      sort: siblings.reduce((m, n) => Math.max(m, n.sort), 0) + 1,
      trashed: false,
      purged: false,
      createdAt: now,
      updatedAt: now,
      dirty: 1,
      ...init,
    };
    await db.notes.add(note);
    return note.id;
  });
  syncEngine.schedule();
  return id;
}

export async function updateNote(id: string, patch: Partial<Omit<LocalNote, 'id' | 'dirty'>>) {
  await writeNotes(async () => {
    const cur = await db.notes.get(id);
    if (!cur) return;
    await db.notes.update(id, { ...patch, updatedAt: nextTimestamp(cur.updatedAt), dirty: 1 });
  });
  syncEngine.schedule();
}

async function descendants(id: string): Promise<LocalNote[]> {
  const all = await db.notes.toArray();
  const byParent = new Map<string, LocalNote[]>();
  for (const n of all) {
    if (!n.parentId) continue;
    if (!byParent.has(n.parentId)) byParent.set(n.parentId, []);
    byParent.get(n.parentId)!.push(n);
  }
  const out: LocalNote[] = [];
  const stack = [id];
  while (stack.length) {
    for (const child of byParent.get(stack.pop()!) ?? []) {
      out.push(child);
      stack.push(child.id);
    }
  }
  return out;
}

async function setTrashed(id: string, trashed: boolean) {
  await writeNotes(async () => {
    const ids = [id, ...(await descendants(id)).map((n) => n.id)];
    for (const nid of ids) {
      const cur = await db.notes.get(nid);
      if (cur && !cur.purged)
        await db.notes.update(nid, { trashed, updatedAt: nextTimestamp(cur.updatedAt), dirty: 1 });
    }
  });
  syncEngine.schedule();
}

export const trashNote = (id: string) => setTrashed(id, true);

export async function restoreNote(id: string) {
  await writeNotes(async () => {
    const note = await db.notes.get(id);
    if (note?.parentId) {
      const parent = await db.notes.get(note.parentId);
      if (!parent || parent.trashed)
        await db.notes.update(id, {
          parentId: null,
          updatedAt: nextTimestamp(note.updatedAt),
          dirty: 1,
        });
    }
    const ids = [id, ...(await descendants(id)).map((n) => n.id)];
    for (const nid of ids) {
      const cur = await db.notes.get(nid);
      if (cur && !cur.purged)
        await db.notes.update(nid, {
          trashed: false,
          updatedAt: nextTimestamp(cur.updatedAt),
          dirty: 1,
        });
    }
  });
  syncEngine.schedule();
}

export async function purgeNote(id: string) {
  await writeNotes(async () => {
    const ids = [id, ...(await descendants(id)).map((n) => n.id)];
    for (const nid of ids) {
      const cur = await db.notes.get(nid);
      if (!cur) continue;
      await db.notes.update(nid, {
        purged: true,
        trashed: true,
        title: '',
        text: '',
        icon: '',
        content: null,
        updatedAt: nextTimestamp(cur.updatedAt),
        dirty: 1,
      });
    }
  });
  syncEngine.schedule();
}

/** Moves a note under a new parent (or to the root). Refuses to create cycles. */
export async function moveNote(id: string, parentId: string | null): Promise<boolean> {
  if (id === parentId) return false;
  const moved = await writeNotes(async () => {
    if (parentId && (await descendants(id)).some((d) => d.id === parentId)) return false;
    const siblings = await siblingsOf(parentId);
    const cur = await db.notes.get(id);
    if (cur)
      await db.notes.update(id, {
        parentId,
        sort: siblings.reduce((m, n) => Math.max(m, n.sort), 0) + 1,
        updatedAt: nextTimestamp(cur.updatedAt),
        dirty: 1,
      });
    return true;
  });
  if (moved) syncEngine.schedule();
  return moved;
}
