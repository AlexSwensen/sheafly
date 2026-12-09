import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Dexie from 'dexie';
import { DatabaseError } from './DatabaseError';
import { db } from '../lib/db';
import { session, withAuthLock } from '../lib/api';
import { makeNote } from '../test/factories';

afterEach(async () => {
  vi.restoreAllMocks();
  if (!db.isOpen()) await db.open();
});

describe('DatabaseError', () => {
  it('shows the underlying error', () => {
    render(<DatabaseError error={new Error('UnknownError: Internal error.')} />);
    expect(screen.getByRole('heading', { name: "Can't open local storage" })).toBeTruthy();
    expect(screen.getByText('UnknownError: Internal error.')).toBeTruthy();
  });

  it('deletes the local database when reset', async () => {
    await db.notes.add(makeNote());
    vi.stubGlobal('confirm', () => true);
    const del = vi.spyOn(Dexie, 'delete');
    render(<DatabaseError error="boom" />);

    fireEvent.click(screen.getByRole('button', { name: 'Reset local data' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith('notes-app'));
    await db.open();
    expect(await db.notes.count()).toBe(0);
  });

  it('shows the error when the reset fails', async () => {
    vi.stubGlobal('confirm', () => true);
    vi.spyOn(Dexie, 'delete').mockRejectedValue(new Error('still broken'));
    render(<DatabaseError error="boom" />);

    fireEvent.click(screen.getByRole('button', { name: 'Reset local data' }));
    expect((await screen.findByRole('alert')).textContent).toContain('still broken');
    expect(
      (screen.getByRole('button', { name: 'Reset local data' }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('does not delete local notes when reset is cancelled', async () => {
    await db.notes.add(makeNote({ dirty: 1 }));
    vi.stubGlobal('confirm', () => false);
    const del = vi.spyOn(Dexie, 'delete');
    render(<DatabaseError error="boom" />);
    fireEvent.click(screen.getByRole('button', { name: 'Reset local data' }));
    expect(del).not.toHaveBeenCalled();
    expect(await db.notes.count()).toBe(1);
  });

  it('does not delete local notes when a sign-in wins the auth lock', async () => {
    await db.notes.add(makeNote({ dirty: 1 }));
    vi.stubGlobal('confirm', () => true);
    let finish!: () => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => (started = resolve));
    const signingIn = withAuthLock(async () => {
      started();
      await new Promise<void>((resolve) => (finish = resolve));
      session.set({ id: 'new', email: 'new@example.com' });
    });
    await ready;
    const del = vi.spyOn(Dexie, 'delete');
    render(<DatabaseError error="boom" />);
    fireEvent.click(screen.getByRole('button', { name: 'Reset local data' }));
    finish();
    await signingIn;
    expect((await screen.findByRole('alert')).textContent).toContain('session changed');
    expect(del).not.toHaveBeenCalled();
    expect(await db.notes.count()).toBe(1);
  });

  it('allows signed-in recovery only while the original session is current', async () => {
    session.set({ id: 'u1', email: 'a@example.com' });
    const identity = session.identity!;
    await db.notes.add(makeNote());
    vi.stubGlobal('confirm', () => true);
    const del = vi.spyOn(Dexie, 'delete');
    const { unmount } = render(<DatabaseError error="boom" identity={identity} />);
    session.set({ id: 'u1', email: 'a@example.com' });
    fireEvent.click(screen.getByRole('button', { name: 'Reset local data' }));
    expect((await screen.findByRole('alert')).textContent).toContain('session changed');
    expect(del).not.toHaveBeenCalled();
    unmount();
    render(<DatabaseError error="boom" identity={session.identity!} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reset local data' }));
    await waitFor(() => expect(del).toHaveBeenCalledOnce());
    await db.open();
    expect(await db.notes.count()).toBe(0);
  });
});
