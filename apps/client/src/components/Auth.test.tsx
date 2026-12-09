import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Auth } from './Auth';
import { session } from '../lib/api';
import { jsonResponse, makeNote } from '../test/factories';
import { db, setMeta } from '../lib/db';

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
