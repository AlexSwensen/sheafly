import type { User } from '@sheafly/shared';

export type { User };

const TOKEN_KEY = 'notes.token';
const USER_KEY = 'notes.user';
const SESSION_KEY = 'notes.session';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const session = {
  get active() {
    return localStorage.getItem(SESSION_KEY) === '1';
  },
  get user(): User | null {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  },
  set(user: User) {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    localStorage.setItem(SESSION_KEY, '1');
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

export async function api<T>(path: string, body?: unknown, expectedUserId?: string): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const ownerId = expectedUserId ?? session.user?.id;
  if (path === '/api/sync' && ownerId) headers['X-Sheafly-User'] = ownerId;
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}
