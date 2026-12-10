import { useState, type FormEvent } from 'react';
import type {
  AuthResponse,
  ChangePasswordRequest,
  ChangePasswordResponse,
  UpdateProfileRequest,
} from '@sheafly/shared';
import {
  api,
  ApiError,
  isCurrentSession,
  session,
  withAuthLock,
  type SessionIdentity,
  type User,
} from '../lib/api';
import { breadcrumbs, crumbCurrent, pageBody, pageHeading, topbar } from './styles';

const labelClass = 'flex flex-col gap-1.5 text-sm text-muted';
const inputClass =
  'w-full px-3 py-2 border border-line rounded-md bg-bg text-fg outline-none focus:border-accent focus:ring-3 focus:ring-accent/25';
const buttonClass =
  'self-start bg-accent text-white rounded-md px-3.5 py-2 text-sm font-medium hover:brightness-108 disabled:opacity-60';

function settingsError(error: unknown) {
  if (error instanceof ApiError && error.status === 401)
    return 'Your session has expired. Log out and sign in again to change settings.';
  if (
    error instanceof TypeError ||
    (error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name))
  )
    return 'Could not confirm the update. Check your connection. It may have been saved; verify before retrying.';
  return error instanceof Error ? error.message : String(error);
}

export function Settings({
  identity,
  user,
  onBack,
}: {
  identity: SessionIdentity;
  user: User;
  onBack: () => void;
}) {
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [profileSuccess, setProfileSuccess] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState('');
  const name = nameDraft ?? user.name ?? user.email;

  async function update<T>(
    path: string,
    body: UpdateProfileRequest | ChangePasswordRequest,
    onUpdated?: (result: T) => void,
  ) {
    return withAuthLock(async () => {
      if (!isCurrentSession(identity))
        throw new Error('This workspace session has changed. Reload before updating settings.');
      if (!navigator.onLine)
        throw new Error('You are offline. Connect to the server to change account settings.');
      const result = await api<T>(path, body, identity.userId, AbortSignal.timeout(10_000));
      if (!isCurrentSession(identity))
        throw new Error('This workspace session has changed. Reload before updating settings.');
      onUpdated?.(result);
      return result;
    });
  }

  async function saveProfile(event: FormEvent) {
    event.preventDefault();
    if (profileBusy) return;
    setProfileError('');
    setProfileSuccess('');
    if (!name.trim() || name.trim().length > 100) {
      setProfileError('Display name must be between 1 and 100 characters.');
      return;
    }
    setProfileBusy(true);
    try {
      const body: UpdateProfileRequest = { name: name.trim() };
      await update<AuthResponse>('/api/auth/profile', body, (result) =>
        session.updateProfile(result.user, identity),
      );
      setNameDraft(null);
      setProfileSuccess('Display name updated.');
    } catch (error) {
      setProfileError(settingsError(error));
    } finally {
      setProfileBusy(false);
    }
  }

  async function changePassword(event: FormEvent) {
    event.preventDefault();
    if (passwordBusy) return;
    setPasswordError('');
    setPasswordSuccess('');
    if (newPassword !== confirmation) {
      setPasswordError('New passwords do not match.');
      return;
    }
    setPasswordBusy(true);
    try {
      const body: ChangePasswordRequest = { currentPassword, newPassword };
      await update<ChangePasswordResponse>('/api/auth/change-password', body);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmation('');
      setPasswordSuccess('Password updated. Your existing sessions remain signed in.');
    } catch (error) {
      setPasswordError(settingsError(error));
    } finally {
      setPasswordBusy(false);
    }
  }

  return (
    <div className="min-h-full">
      <header className={topbar}>
        <div className={breadcrumbs}>
          <span className={crumbCurrent}>Settings</span>
        </div>
        <button type="button" className="link-btn" onClick={onBack}>
          Back to notes
        </button>
      </header>
      <div className={pageBody}>
        <h1 className={pageHeading}>Settings</h1>
        <p className="text-sm text-muted mb-8">Manage your profile and account security.</p>
        <section aria-labelledby="profile-heading" className="pb-8 border-b border-line">
          <h2 id="profile-heading" className="text-lg font-semibold mb-4">
            Profile
          </h2>
          <form onSubmit={saveProfile} className="flex flex-col gap-4 max-w-[420px]">
            <fieldset disabled={profileBusy} className="flex flex-col gap-4">
              <label className={labelClass}>
                Display name
                <input
                  className={inputClass}
                  autoComplete="nickname"
                  required
                  maxLength={100}
                  value={name}
                  onChange={(event) => {
                    setNameDraft(event.target.value);
                    setProfileSuccess('');
                  }}
                />
              </label>
              <div className={labelClass}>
                <span>Email</span>
                <span className="text-fg break-all">{user.email}</span>
              </div>
            </fieldset>
            {profileError && (
              <p role="alert" className="text-sm text-danger">
                {profileError}
              </p>
            )}
            {profileSuccess && (
              <p role="status" className="text-sm text-ok">
                {profileSuccess}
              </p>
            )}
            <button className={buttonClass} disabled={profileBusy}>
              {profileBusy ? 'Saving...' : 'Save name'}
            </button>
          </form>
        </section>
        <section aria-labelledby="security-heading" className="pt-8">
          <h2 id="security-heading" className="text-lg font-semibold mb-1">
            Security
          </h2>
          <p className="text-sm text-muted mb-4">
            Change your password without signing out your devices.
          </p>
          <form onSubmit={changePassword} className="flex flex-col gap-4 max-w-[420px]">
            <input type="hidden" autoComplete="username" value={user.email} />
            <fieldset disabled={passwordBusy} className="flex flex-col gap-4">
              <label className={labelClass}>
                Current password
                <input
                  className={inputClass}
                  type="password"
                  autoComplete="current-password"
                  required
                  maxLength={256}
                  value={currentPassword}
                  onChange={(event) => {
                    setCurrentPassword(event.target.value);
                    setPasswordSuccess('');
                  }}
                />
              </label>
              <label className={labelClass}>
                New password
                <input
                  className={inputClass}
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={256}
                  aria-describedby="password-help"
                  value={newPassword}
                  onChange={(event) => {
                    setNewPassword(event.target.value);
                    setPasswordSuccess('');
                  }}
                />
              </label>
              <p id="password-help" className="text-xs text-muted -mt-2">
                Use 8 to 256 characters.
              </p>
              <label className={labelClass}>
                Confirm new password
                <input
                  className={inputClass}
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={256}
                  value={confirmation}
                  onChange={(event) => {
                    setConfirmation(event.target.value);
                    setPasswordSuccess('');
                  }}
                />
              </label>
            </fieldset>
            {passwordError && (
              <p role="alert" className="text-sm text-danger">
                {passwordError}
              </p>
            )}
            {passwordSuccess && (
              <p role="status" className="text-sm text-ok">
                {passwordSuccess}
              </p>
            )}
            <button className={buttonClass} disabled={passwordBusy}>
              {passwordBusy ? 'Updating...' : 'Change password'}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
