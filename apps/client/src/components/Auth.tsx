import { useEffect, useState, type FormEvent } from 'react';
import type { AuthRequest, AuthResponse, ConfigResponse } from '@sheafly/shared';
import { api, session, withAuthLock } from '../lib/api';
import { claimLocalOwnership, db, localOwnership, resetLocalData } from '../lib/db';
import { DatabaseError } from './DatabaseError';

const labelClass = 'flex flex-col gap-1.5 text-[13px] text-muted';
const inputClass =
  'px-2.5 py-2 border border-line rounded-md bg-hover text-fg text-[15px] outline-none focus:border-accent focus:ring-3 focus:ring-accent/25';

export function Auth({ onAuthed }: { onAuthed: () => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [allowSignup, setAllowSignup] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [databaseError, setDatabaseError] = useState<{ error: unknown } | null>(null);

  useEffect(() => {
    api<ConfigResponse>('/api/config')
      .then((c) => setAllowSignup(c.allowSignup))
      .catch(() => {});
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await withAuthLock(async () => {
        if (session.active)
          throw new Error('Another tab has already signed in. Reload to continue.');
        const owner = session.user;
        let local: Awaited<ReturnType<typeof localOwnership>>;
        try {
          local = await localOwnership();
        } catch (error) {
          setDatabaseError({ error });
          return;
        }
        const unknownOwner = !owner && !local.ownerId && local.hasData;
        if (mode === 'signup' && (owner || local.ownerId || unknownOwner))
          throw new Error(
            'This device has local notes for another account. Sign in to that account first.',
          );
        const body: AuthRequest = { email, password };
        const res = await api<AuthResponse>(`/api/auth/${mode}`, body);
        if (
          unknownOwner &&
          !confirm(
            `This device has local notes with an unknown owner. Only continue if they belong to ${res.user.email}; otherwise they could sync to the wrong account. Continue?`,
          )
        ) {
          await api('/api/auth/logout', {});
          throw new Error('Sign-in cancelled. Your local notes have not been changed.');
        }
        let claimed: boolean;
        try {
          claimed = await claimLocalOwnership(res.user.id, owner?.id, unknownOwner);
        } catch (error) {
          await api('/api/auth/logout', {});
          setDatabaseError({ error });
          return;
        }
        if (!claimed) {
          await api('/api/auth/logout', {});
          throw new Error(
            'This device has local notes for a different account. Sign in to that account first.',
          );
        }
        session.set(res.user);
        onAuthed();
      });
    } catch (err) {
      setError(
        err instanceof TypeError
          ? 'Cannot reach the server. Check your connection.'
          : (err as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }

  async function clearLocalData() {
    if (
      !confirm(
        'Remove all local notes from this device? Unsynced changes will be permanently lost.',
      )
    )
      return;
    setBusy(true);
    setError('');
    try {
      await withAuthLock(async () => {
        if (session.active)
          throw new Error('Another tab has already signed in. Reload to continue.');
        await resetLocalData();
        await db.open();
        session.clear();
      });
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  if (databaseError) return <DatabaseError error={databaseError.error} />;

  return (
    <div className="min-h-full grid place-items-center p-6 bg-sidebar">
      <form
        className="w-full max-w-[360px] flex flex-col gap-3.5 bg-bg p-8 rounded-xl shadow-pop"
        onSubmit={submit}
      >
        <div className="text-4xl">📝</div>
        <h1 className="text-2xl font-bold">
          {mode === 'login' ? 'Welcome back' : 'Create your account'}
        </h1>
        <p className="-mt-2 mb-1 text-sm text-muted">Your notes, synced across all your devices.</p>
        <label className={labelClass}>
          Email
          <input
            className={inputClass}
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoFocus
          />
        </label>
        <label className={labelClass}>
          Password
          <input
            className={inputClass}
            type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            required
            minLength={mode === 'signup' ? 8 : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && (
          <div className="text-danger text-[13px]" role="alert">
            {error}
          </div>
        )}
        <button
          className="bg-accent text-white rounded-md px-3.5 py-[9px] font-medium hover:brightness-108 disabled:opacity-60"
          disabled={busy}
        >
          {busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Sign up'}
        </button>
        {(allowSignup || mode === 'signup') && (
          <button
            type="button"
            className="link-btn"
            onClick={() => setMode(mode === 'login' ? 'signup' : 'login')}
          >
            {mode === 'login'
              ? "Don't have an account? Sign up"
              : 'Already have an account? Log in'}
          </button>
        )}
        <button type="button" className="link-btn" disabled={busy} onClick={clearLocalData}>
          Remove local notes
        </button>
      </form>
    </div>
  );
}
