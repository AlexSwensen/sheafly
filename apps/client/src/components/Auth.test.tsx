import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Auth } from './Auth';
import { session } from '../lib/api';
import { jsonResponse, makeNote } from '../test/factories';
import { db, getMeta, setMeta } from '../lib/db';

/** Answers `/api/config` with `allowSignup` and every other call with `respond`. */
function mockApi(
  respond: (path: string, body: unknown) => Response | Promise<Response>,
  allowSignup = true,
) {
  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/config') return jsonResponse({ allowSignup });
    return respond(path, init?.body ? JSON.parse(init.body as string) : undefined);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function fillIn(email: string, password: string) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Password'), password);
  return user;
}

describe('Auth', () => {
  it('only removes preserved local notes after confirmation, while signed out', async () => {
    session.set({ id: 'old', email: 'old@example.com' });
    session.invalidate();
    await db.notes.add(makeNote({ dirty: 1 }));
    await setMeta('owner', 'old');
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal('confirm', confirm);
    mockApi(() => jsonResponse({}));
    render(<Auth onAuthed={() => {}} />);
    const button = screen.getByRole('button', { name: 'Remove local notes' });
    fireEvent.click(button);
    expect(await db.notes.count()).toBe(1);
    fireEvent.click(button);
    await waitFor(() => expect(session.user).toBeNull());
    expect(await db.notes.count()).toBe(0);
    expect(await getMeta('owner')).toBeUndefined();
  });

  it('does not remove local data if another tab signed in', async () => {
    await db.notes.add(makeNote({ dirty: 1 }));
    vi.stubGlobal('confirm', () => true);
    mockApi(() => jsonResponse({}));
    render(<Auth onAuthed={() => {}} />);
    session.set({ id: 'other', email: 'other@example.com' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove local notes' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/already signed in/);
    expect(await db.notes.count()).toBe(1);
    expect(session.user?.id).toBe('other');
  });

  it('logs in, stores the session and reports success', async () => {
    const fetchMock = mockApi(() =>
      jsonResponse({ token: 'tok', user: { id: 'u1', email: 'a@example.com' } }),
    );
    const onAuthed = vi.fn();
    render(<Auth onAuthed={onAuthed} />);

    const user = await fillIn('a@example.com', 'password123');
    await user.click(screen.getByRole('button', { name: 'Log in' }));

    await waitFor(() => expect(onAuthed).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/login',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(session.active).toBe(true);
    expect(session.user).toEqual({ id: 'u1', email: 'a@example.com' });
  });

  it('switches to sign-up and posts to the signup endpoint', async () => {
    const fetchMock = mockApi(() =>
      jsonResponse({ token: 'tok', user: { id: 'u1', email: 'new@example.com' } }),
    );
    const onAuthed = vi.fn();
    render(<Auth onAuthed={onAuthed} />);

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Sign up/ }));
    expect(screen.getByRole('heading', { name: 'Create your account' })).toBeTruthy();
    expect(screen.getByLabelText('Password').getAttribute('minlength')).toBe('8');

    await fillIn('new@example.com', 'password123');
    await user.click(screen.getByRole('button', { name: 'Sign up' }));

    await waitFor(() => expect(onAuthed).toHaveBeenCalled());
    const [path, init] = fetchMock.mock.calls.at(-1)!;
    expect(path).toBe('/api/auth/signup');
    expect(JSON.parse(init!.body as string)).toEqual({
      email: 'new@example.com',
      password: 'password123',
    });
  });

  it('shows the server error and stays on the form', async () => {
    mockApi(() => jsonResponse({ error: 'Invalid email or password' }, 401));
    const onAuthed = vi.fn();
    render(<Auth onAuthed={onAuthed} />);

    const user = await fillIn('a@example.com', 'wrong-password');
    await user.click(screen.getByRole('button', { name: 'Log in' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Invalid email or password');
    expect(onAuthed).not.toHaveBeenCalled();
    expect(session.active).toBe(false);
    expect(screen.getByRole('button', { name: 'Log in' })).toHaveProperty('disabled', false);
  });

  it('keeps local notes bound to their previous user after a session expires', async () => {
    session.set({ id: 'old', email: 'old@example.com' });
    session.invalidate();
    const fetchMock = mockApi((path) =>
      path === '/api/auth/logout'
        ? jsonResponse({ success: true })
        : jsonResponse({ user: { id: 'new', email: 'new@example.com' } }),
    );
    const onAuthed = vi.fn();
    render(<Auth onAuthed={onAuthed} />);
    const user = await fillIn('new@example.com', 'password123');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/different account/);
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/logout', expect.anything());
    expect(session.user?.id).toBe('old');
    expect(session.active).toBe(false);
    expect(onAuthed).not.toHaveBeenCalled();
  });

  it('asks before associating ownerless local notes with an account', async () => {
    await db.notes.add(makeNote({ dirty: 1 }));
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    mockApi((path) =>
      path === '/api/auth/logout'
        ? jsonResponse({ success: true })
        : jsonResponse({ user: { id: 'new', email: 'new@example.com' } }),
    );
    const onAuthed = vi.fn();
    render(<Auth onAuthed={onAuthed} />);
    const user = await fillIn('new@example.com', 'password123');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Sign-in cancelled/);
    expect(confirm).toHaveBeenCalledOnce();
    expect(await db.notes.count()).toBe(1);
    expect(session.active).toBe(false);
    expect(onAuthed).not.toHaveBeenCalled();
  });

  it('allows associating ownerless sync state after explicit confirmation', async () => {
    await setMeta('seq', 10);
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    mockApi(() => jsonResponse({ user: { id: 'new', email: 'new@example.com' } }));
    const onAuthed = vi.fn();
    render(<Auth onAuthed={onAuthed} />);
    const user = await fillIn('new@example.com', 'password123');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(onAuthed).toHaveBeenCalledOnce());
    expect(session.user?.id).toBe('new');
    expect(await getMeta('seq')).toBeUndefined();
  });

  it('offers local database recovery when signed out', async () => {
    vi.spyOn(db.notes, 'count').mockRejectedValueOnce(new Error('database unavailable'));
    mockApi(() => jsonResponse({ user: { id: 'u1', email: 'a@example.com' } }));
    render(<Auth onAuthed={() => {}} />);
    const user = await fillIn('a@example.com', 'password123');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect(await screen.findByRole('button', { name: 'Reset local data' })).toBeTruthy();
    expect(session.active).toBe(false);
  });

  it('serializes competing sign-ins before claiming the local database', async () => {
    let finishFirst!: (response: Response) => void;
    const fetchMock = mockApi((path, body) => {
      if (path === '/api/auth/logout') return jsonResponse({ success: true });
      const email = (body as { email: string }).email;
      if (email === 'first@example.com') return new Promise((resolve) => (finishFirst = resolve));
      return jsonResponse({ user: { id: 'second', email } });
    });
    const first = render(<Auth onAuthed={() => {}} />);
    const second = render(<Auth onAuthed={() => {}} />);
    for (const [view, email] of [
      [first, 'first@example.com'],
      [second, 'second@example.com'],
    ] as const) {
      fireEvent.change(within(view.container).getByLabelText('Email'), {
        target: { value: email },
      });
      fireEvent.change(within(view.container).getByLabelText('Password'), {
        target: { value: 'password123' },
      });
    }
    fireEvent.click(within(first.container).getByRole('button', { name: 'Log in' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.filter(([path]) => path === '/api/auth/login')).toHaveLength(1),
    );
    fireEvent.click(within(second.container).getByRole('button', { name: 'Log in' }));
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/auth/login')).toHaveLength(1);
    finishFirst(jsonResponse({ user: { id: 'first', email: 'first@example.com' } }));
    expect((await within(second.container).findByRole('alert')).textContent).toMatch(
      /already signed in/,
    );
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/auth/login')).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/auth/logout')).toHaveLength(0);
    expect(await getMeta('owner')).toBe('first');
    expect(session.user?.id).toBe('first');
  });

  it('explains when the server cannot be reached', async () => {
    mockApi(() => Promise.reject(new TypeError('Failed to fetch')));
    render(<Auth onAuthed={() => {}} />);

    const user = await fillIn('a@example.com', 'password123');
    await user.click(screen.getByRole('button', { name: 'Log in' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/Cannot reach the server/);
  });

  it('hides the sign-up link when the server has sign-ups disabled', async () => {
    const fetchMock = mockApi(() => jsonResponse({}), false);
    render(<Auth onAuthed={() => {}} />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/config', expect.anything()));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Sign up/ })).toBeNull());
  });
});
