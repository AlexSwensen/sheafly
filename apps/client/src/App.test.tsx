import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import { db } from './lib/db';
import { session } from './lib/api';
import { syncEngine } from './lib/sync';
import { jsonResponse, makeNote } from './test/factories';

class FakeEventSource {
  addEventListener() {}
  close() {}
}

function signIn() {
  session.set({ id: 'u1', email: 'ada@example.com' });
}

function setHash(hash: string) {
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

beforeEach(() => {
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      jsonResponse(
        path === '/api/me'
          ? { id: 'u1', email: 'ada@example.com', name: 'ada@example.com' }
          : { seq: 0, more: false, changes: [], allowSignup: true },
      ),
    ),
  );
  vi.spyOn(syncEngine, 'schedule').mockImplementation(() => {});
  vi.spyOn(syncEngine, 'start').mockImplementation(() => {});
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
});

describe('App', () => {
  it('shows the login screen when signed out', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeTruthy();
  });

  it('shows the workspace and starts syncing when signed in', async () => {
    signIn();
    render(<App />);

    expect(await screen.findByText('ada@example.com')).toBeTruthy();
    expect(screen.getByText('🏠 Home')).toBeTruthy();
    await waitFor(() => expect(syncEngine.start).toHaveBeenCalled());
  });

  it('routes to pages, the trash, and missing pages', async () => {
    signIn();
    await db.notes.bulkAdd([
      makeNote({ id: 'page', title: 'My page' }),
      makeNote({ id: 'gone', purged: true, trashed: true }),
    ]);
    render(<App />);

    setHash('#/p/page');
    expect(await screen.findByDisplayValue('My page')).toBeTruthy();

    setHash('#/trash');
    expect(await screen.findByRole('heading', { name: 'Trash' })).toBeTruthy();

    setHash('#/p/gone');
    expect(await screen.findByText('This page was permanently deleted.')).toBeTruthy();

    setHash('#/p/nope');
    expect(await screen.findByText('Page not found.')).toBeTruthy();
  });

  it('opens settings from the profile menu, updates the sidebar and returns to the previous note', async () => {
    signIn();
    await db.notes.add(makeNote({ id: 'page', title: 'Return here' }));
    window.location.hash = '#/p/page';
    const profile = { id: 'u1', email: 'ada@example.com', name: 'Ada' };
    vi.mocked(fetch).mockImplementation(async (path) =>
      jsonResponse(
        path === '/api/auth/profile' ? { user: { ...profile, name: 'Updated Ada' } } : profile,
      ),
    );
    render(<App />);
    await screen.findByDisplayValue('Return here');
    fireEvent.click(await screen.findByRole('button', { name: 'Account menu for Ada' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Settings/ }));
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Updated Ada' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(
      await screen.findByRole('button', { name: 'Account menu for Updated Ada' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to notes' }));
    expect(await screen.findByDisplayValue('Return here')).toBeTruthy();
  });

  it('refreshes profiles on reconnect and responds to profile changes in another tab without ending the session', async () => {
    signIn();
    const identity = session.identity;
    render(<App />);
    await screen.findByRole('button', { name: 'Account menu for ada@example.com' });
    await waitFor(() => expect(session.user?.name).toBe('ada@example.com'));
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ ...session.user, name: 'Remote Ada' }));
    fireEvent(window, new Event('online'));
    expect(await screen.findByRole('button', { name: 'Account menu for Remote Ada' })).toBeTruthy();
    localStorage.setItem('notes.user', JSON.stringify({ ...session.user, name: 'Other tab' }));
    fireEvent(window, new StorageEvent('storage', { key: 'notes.user' }));
    expect(await screen.findByRole('button', { name: 'Account menu for Other tab' })).toBeTruthy();
    expect(session.identity).toEqual(identity);
  });

  it('orders a pending profile refresh before a same-value display name save', async () => {
    signIn();
    window.location.hash = '#/settings';
    let finishRefresh!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation((path) =>
      path === '/api/me'
        ? new Promise((resolve) => {
            finishRefresh = resolve;
          })
        : Promise.resolve(jsonResponse({ user: { ...session.user, name: 'Ada' } })),
    );
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Display name'), { target: { value: 'Ada' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    await act(async () => {
      finishRefresh(jsonResponse({ id: 'u1', email: 'ada@example.com', name: 'Remote Bob' }));
    });
    expect(await screen.findByRole('button', { name: 'Account menu for Ada' })).toBeTruthy();
    expect(session.user?.name).toBe('Ada');
  });

  it('keeps the refresh error visible when unrelated storage keys change', async () => {
    signIn();
    vi.mocked(fetch).mockRejectedValue(new TypeError('offline'));
    render(<App />);
    expect(await screen.findByText(/could not be refreshed/)).toBeTruthy();
    fireEvent(window, new StorageEvent('storage', { key: 'notes.expanded' }));
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('expands the sidebar to reveal the current page', async () => {
    signIn();
    await db.notes.bulkAdd([
      makeNote({ id: 'top', title: 'Top' }),
      makeNote({ id: 'mid', title: 'Mid', parentId: 'top' }),
      makeNote({ id: 'deep', title: 'Deep', parentId: 'mid' }),
    ]);
    window.location.hash = '#/p/deep';
    render(<App />);

    await waitFor(() => expect(screen.getAllByText('Deep').length).toBeGreaterThan(1));
    expect(JSON.parse(localStorage.getItem('notes.expanded')!).sort()).toEqual(['mid', 'top']);
  });

  it('opens search with Ctrl+K and toggles the sidebar with Ctrl+\\', async () => {
    signIn();
    const addEventListener = vi.spyOn(window, 'addEventListener');
    render(<App />);
    await screen.findByText('ada@example.com');
    await waitFor(() =>
      expect(addEventListener).toHaveBeenCalledWith('keydown', expect.any(Function)),
    );

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByRole('dialog', { name: 'Search' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.keyDown(window, { key: '\\', ctrlKey: true });
    expect(screen.queryByText('ada@example.com')).toBeNull();
    fireEvent.click(screen.getByTitle(/Open sidebar/));
    expect(screen.getByText('ada@example.com')).toBeTruthy();
  });

  it('asks before logging out with unsynced changes and stays signed in if cancelled', async () => {
    signIn();
    await db.notes.add(makeNote({ dirty: 1 }));
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: /Log out/ }));
    await waitFor(() =>
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining("1 change(s) haven't synced")),
    );
    expect(session.active).toBe(true);
    expect(await db.notes.count()).toBe(1);
  });

  it('keeps edits made while logout is in flight', async () => {
    signIn();
    await db.notes.add(makeNote({ id: 'page', title: 'Before', dirty: 0 }));
    window.location.hash = '#/p/page';
    let finishLogout!: (response: Response) => void;
    const fetchMock = vi.fn((path: string) =>
      path === '/api/me'
        ? Promise.resolve(jsonResponse({ id: 'u1', email: 'ada@example.com' }))
        : new Promise<Response>((resolve) => (finishLogout = resolve)),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    const title = await screen.findByDisplayValue('Before');
    fireEvent.click(screen.getByRole('button', { name: /Log out/ }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/auth/logout', expect.anything()),
    );
    fireEvent.change(title, { target: { value: 'During logout' } });
    finishLogout(jsonResponse({ success: true }));
    await waitFor(() => expect(session.active).toBe(false));
    await waitFor(async () =>
      expect(await db.notes.get('page')).toMatchObject({ title: 'During logout', dirty: 1 }),
    );
    expect(session.user?.id).toBe('u1');
  });

  it('offers to lock locally when server logout fails and preserves unsynced notes', async () => {
    signIn();
    await db.notes.add(makeNote({ id: 'page', title: 'Private', dirty: 1 }));
    window.location.hash = '#/p/page';
    const confirm = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(true);
    vi.stubGlobal('confirm', confirm);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    const stop = vi.spyOn(syncEngine, 'stop');
    render(<App />);
    await screen.findByDisplayValue('Private');
    fireEvent.click(screen.getByRole('button', { name: /Log out/ }));
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeTruthy();
    expect(confirm).toHaveBeenLastCalledWith(
      expect.stringContaining('server session may still be active'),
    );
    expect(session.active).toBe(false);
    expect(session.user?.id).toBe('u1');
    expect(await db.notes.get('page')).toMatchObject({ title: 'Private', dirty: 1 });
    expect(stop).toHaveBeenCalled();
  });

  it('keeps the workspace open when local locking is declined', async () => {
    signIn();
    await db.notes.add(makeNote({ id: 'page', title: 'Private', dirty: 0 }));
    window.location.hash = '#/p/page';
    vi.stubGlobal('confirm', () => false);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    render(<App />);
    await screen.findByDisplayValue('Private');
    fireEvent.click(screen.getByRole('button', { name: /Log out/ }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/auth/logout', expect.anything()));
    await waitFor(() => expect(session.active).toBe(true));
    expect(screen.getByDisplayValue('Private')).toBeTruthy();
  });

  it('offers local locking when a stalled logout reaches its timeout', async () => {
    signIn();
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const fetchMock = vi.fn((path: string, init?: RequestInit) =>
      path === '/api/me'
        ? Promise.resolve(jsonResponse({ id: 'u1', email: 'ada@example.com' }))
        : new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('Request timed out')));
          }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const confirm = vi.fn(() => true);
    vi.stubGlobal('confirm', confirm);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /Log out/ }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/auth/logout', expect.anything()),
    );
    expect(timeout).toHaveBeenCalledWith(10_000);
    controller.abort();
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeTruthy();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Request timed out'));
    expect(session.active).toBe(false);
  });

  it('blocks stale logout and closes the workspace after another tab signs in', async () => {
    signIn();
    const alert = vi.fn();
    vi.stubGlobal('alert', alert);
    const fetchMock = vi.mocked(fetch);
    render(<App />);
    const logout = await screen.findByRole('button', { name: /Log out/ });
    session.set({ id: 'u2', email: 'new@example.com' });
    fireEvent.click(logout);
    await waitFor(() =>
      expect(alert).toHaveBeenCalledWith(expect.stringContaining('session has changed')),
    );
    expect(fetchMock).not.toHaveBeenCalledWith('/api/auth/logout', expect.anything());
    expect(session.user?.id).toBe('u2');
    fireEvent(window, new StorageEvent('storage', { key: 'notes.session' }));
    expect(await screen.findByText(/session changed in another tab/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Log out/ })).toBeNull();
  });

  it('clears the session when the server rejects it', async () => {
    signIn();
    render(<App />);
    await screen.findByText('ada@example.com');

    syncEngine.onUnauthorized();
    expect(session.active).toBe(false);
    expect(session.user?.id).toBe('u1');
  });

  it('offers to reset local data when the database fails to open', async () => {
    signIn();
    vi.spyOn(db, 'open').mockRejectedValue(new Error('UnknownError: Internal error.'));
    render(<App />);

    expect(await screen.findByRole('button', { name: 'Reset local data' })).toBeTruthy();
    expect(screen.queryByText('ada@example.com')).toBeNull();
    expect(syncEngine.start).not.toHaveBeenCalled();
    vi.mocked(db.open).mockRestore();
  });

  it('blocks the workspace and login when not served over HTTPS', () => {
    vi.stubGlobal('isSecureContext', false);
    signIn();
    render(<App />);
    expect(screen.getByRole('alert').textContent).toContain('requires HTTPS');
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).toBeNull();
    expect(syncEngine.start).not.toHaveBeenCalled();
  });

  it('shows no warning over HTTPS', () => {
    render(<App />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
