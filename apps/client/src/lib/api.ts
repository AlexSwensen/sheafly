import type { User } from '@sheafly/shared';
import { uuid } from './uuid';

export type { User };

const TOKEN_KEY = 'notes.token';
const USER_KEY = 'notes.user';
const SESSION_KEY = 'notes.session';

export interface SessionIdentity {
  userId: string;
  generation: string;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const session = {
  get active() {
    return !!this.generation;
  },
  get generation() {
    return localStorage.getItem(SESSION_KEY);
  },
  get user(): User | null {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  },
  get identity(): SessionIdentity | null {
    const user = this.user;
    const generation = this.generation;
    return user && generation ? { userId: user.id, generation } : null;
  },
  set(user: User) {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    localStorage.setItem(SESSION_KEY, uuid());
  },
  updateProfile(user: User, identity: SessionIdentity) {
    if (!isCurrentSession(identity) || user.id !== identity.userId)
      throw new Error('This workspace session has changed. Reload before updating settings.');
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    window.dispatchEvent(new Event('notes:profile'));
  },
  invalidate() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(SESSION_KEY);
  },
  clear() {
    this.invalidate();
    localStorage.removeItem(USER_KEY);
  },
};

export function isCurrentSession(identity: SessionIdentity): boolean {
  return session.generation === identity.generation && session.user?.id === identity.userId;
}

export function withAuthLock<T>(callback: () => Promise<T>): Promise<T> {
  if (!window.isSecureContext || !navigator.locks)
    throw new Error('Authentication requires HTTPS and a browser that supports Web Locks.');
  return navigator.locks.request('notes.auth', callback);
}

export async function api<T>(
  path: string,
  body?: unknown,
  expectedUserId?: string,
  signal?: AbortSignal,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const ownerId = expectedUserId ?? session.user?.id;
  if (
    ownerId &&
    (path === '/api/sync' || path === '/api/auth/profile' || path === '/api/auth/change-password')
  )
    headers['X-Sheafly-User'] = ownerId;
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}
