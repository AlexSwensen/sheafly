import 'fake-indexeddb/auto';
import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { db } from '../lib/db';
import { session } from '../lib/api';
import { pinWorkspace } from '../lib/notes';

export function setTestWorkspace() {
  session.set({ id: 'test-user', email: 'test@example.com' });
  pinWorkspace(session.identity!);
}

// jsdom doesn't implement layout, which ProseMirror uses for scrolling and selection.
Element.prototype.scrollIntoView = () => {};
const emptyRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects = emptyRects;
Range.prototype.getBoundingClientRect = () => new DOMRect();
document.elementFromPoint = () => null;

beforeEach(async () => {
  vi.stubGlobal('isSecureContext', true);
  let queue = Promise.resolve();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (_name: string, callback: () => Promise<unknown>) => {
        const result = queue.then(callback);
        queue = result.then(
          () => {},
          () => {},
        );
        return result;
      },
    },
  });
  await db.notes.clear();
  await db.meta.clear();
});

afterEach(async () => {
  cleanup();
  if (db.isOpen()) await db.transaction('rw', db.notes, db.meta, async () => {});
  localStorage.clear();
  sessionStorage.clear();
  window.location.hash = '';
});
