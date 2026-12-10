import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Settings } from './Settings';
import { session } from '../lib/api';
import { db } from '../lib/db';
import { jsonResponse, makeNote } from '../test/factories';
import { setTestWorkspace } from '../test/setup';

function showSettings() {
  return render(<Settings identity={session.identity!} user={session.user!} onBack={() => {}} />);
}

function fillPasswords(newPassword = 'replacement123', confirmation = newPassword) {
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'password123' } });
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: newPassword } });
  fireEvent.change(screen.getByLabelText('Confirm new password'), {
    target: { value: confirmation },
  });
}

beforeEach(() => {
  setTestWorkspace();
  vi.stubGlobal('fetch', vi.fn());
});

describe('Settings', () => {
  it('saves a trimmed display name without rotating the session or touching unsynced notes', async () => {
    const originalIdentity = session.identity;
    const note = makeNote({ dirty: 1 });
    await db.notes.add(note);
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({
        user: { ...session.user, name: 'Ada' },
      }),
    );
    showSettings();
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: '  Ada  ' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByText('Display name updated.')).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith(
      '/api/auth/profile',
      expect.objectContaining({
        body: JSON.stringify({ name: 'Ada' }),
        headers: { 'Content-Type': 'application/json', 'X-Sheafly-User': originalIdentity!.userId },
      }),
    );
    expect(session.user?.name).toBe('Ada');
    expect(session.identity).toEqual(originalIdentity);
    expect(await db.notes.get(note.id)).toEqual(note);
  });

  it('rejects whitespace-only names and mismatched passwords without sending requests', async () => {
    showSettings();
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: '   ' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(screen.getByText(/Display name must be/)).toBeTruthy();
    fillPasswords('replacement123', 'different123');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(screen.getByText('New passwords do not match.')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('clears password fields after success and keeps the session', async () => {
    const identity = session.identity;
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ success: true }));
    showSettings();
    fillPasswords();
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText(/Password updated/)).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith(
      '/api/auth/change-password',
      expect.objectContaining({
        body: JSON.stringify({ currentPassword: 'password123', newPassword: 'replacement123' }),
      }),
    );
    for (const label of ['Current password', 'New password', 'Confirm new password'])
      expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe('');
    expect(session.identity).toEqual(identity);
  });

  it.each([
    [400, 'Current password is incorrect', 'Current password is incorrect'],
    [401, 'Unauthorized', 'Your session has expired'],
    [429, 'Too many requests. Try again later.', 'Too many requests'],
  ])(
    'shows a useful error for status %s without claiming success',
    async (status, error, message) => {
      vi.mocked(fetch).mockResolvedValue(jsonResponse({ error }, status));
      showSettings();
      fillPasswords();
      await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
      expect((await screen.findByRole('alert')).textContent).toContain(message);
      expect(screen.queryByRole('status')).toBeNull();
      expect(session.active).toBe(true);
    },
  );

  it('reports an uncertain outcome on network failure instead of claiming the update failed', async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'));
    showSettings();
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Ada' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect((await screen.findByRole('alert')).textContent).toContain('It may have been saved');
    expect(session.user?.name).toBeUndefined();
  });

  it('blocks offline and stale-workspace submissions', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    showSettings();
    fillPasswords();
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect((await screen.findByRole('alert')).textContent).toContain('You are offline');
    online.mockReturnValue(true);
    session.set({ id: 'another', email: 'other@example.com' });
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect((await screen.findByRole('alert')).textContent).toContain('session has changed');
    expect(fetch).not.toHaveBeenCalled();
    online.mockRestore();
  });

  it('prevents duplicate submissions while an update is pending', async () => {
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    showSettings();
    fillPasswords();
    const save = screen.getByRole('button', { name: 'Change password' });
    await userEvent.dblClick(save);
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect((save as HTMLButtonElement).disabled).toBe(true);
    finish(jsonResponse({ success: true }));
    expect(await screen.findByText(/Password updated/)).toBeTruthy();
  });
});
