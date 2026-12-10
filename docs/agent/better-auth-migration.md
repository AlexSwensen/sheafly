# Better Auth migration

## Decisions

- Preserve existing user IDs, email addresses, notes and passwords. Existing bearer sessions require
  a fresh login; IndexedDB is not deleted on upgrade.
- Use cookie sessions, route-level rate limiting and Better Auth's built-in rate limiting. The public application API is
  provider-neutral; `packages/auth/src/provider.ts` is the server-side contract and
  `packages/auth/src/better-auth.ts` implements it. The client does not import Better Auth.
- Keep all Drizzle schemas and migrations in `packages/db`. Phase 1 is additive: `notes.user_id`
  continues to reference `users`, while Better Auth uses `user`, `account`, `session` and
  `verification`. A database trigger creates the required `users` owner row for new accounts.
- Retire legacy hashes after successful login, rather than keep them for rollback. New accounts
  never receive a legacy password hash. Rollback requires a pre-upgrade backup and recovery of any
  changes since that backup.

## Migration

At startup, after the Drizzle migration, the auth provider copies existing users and their legacy
credential hashes in a single SQLite transaction, preserving IDs and timestamps. A `meta` marker
makes the copy idempotent. The old user table remains the authoritative source of public email
addresses and enforces case-insensitive uniqueness.

Migrated Better Auth users receive deterministic internal email aliases: the old email validation
accepted addresses that Better Auth's newer validation rejects. The provider looks up the original
email case-insensitively and uses the alias internally. These aliases are not exposed in the public
API. New signups use Better Auth's email validation.

The verifier recognizes the old `scrypt$...` format and otherwise delegates to Better Auth. After a
successful login, a compare-and-set replaces the old credential with a native Better Auth hash and
retires the copy in `users` in the same transaction. An unsuccessful login does not alter either
hash. SQLite pages, WAL files and backups may still contain previous hashes; removing the live row
value is not secure erasure.

The old foreign key means new Better Auth users need a `users` row; the insert trigger creates it
atomically with a non-credential placeholder. A separate trigger enforces the disabled-signup rule
even if multiple requests race for the first account. Runtime startup writes that setting to `meta`.
All server instances sharing a database must use the same signup configuration.

Signup runs in an explicitly awaited SQLite transaction. Since node:sqlite exposes a synchronous
connection, all server database accesses must use the database's exclusive queue while signup can
be in progress; otherwise unrelated writes could accidentally join the transaction. The auth
provider queues its own operations, and sync queues its database work. Do not enable the Drizzle
adapter's async transaction callback on node:sqlite.

## Sessions and local data

Better Auth issues HTTP-only, same-site cookies with a 90-day expiry. HTTPS cookies are secure;
authentication and sync require HTTPS, except for loopback HTTP connections to localhost.
The application serves HTTPS by default using a persistent local CA and a server certificate for
the configured `TLS_HOST`. Restarting with a changed host replaces the server certificate but
keeps the CA, so devices that already trust it do not need to trust a new CA. Docker Compose
configuration changes require `docker compose up -d` to recreate the container. For external TLS
termination, `HTTPS_ENABLED=false` and `TRUST_PROXY=true` let the proxy provide HTTPS and the
actual client IP. The proxy must replace forwarded headers and direct access to the server should be restricted.
The server checks certificate renewal daily and reloads the TLS context without restarting; failed
checks are logged and retried. Certificate generation uses a SQLite lock released on process exit,
and the private CA file contains a recoverable copy of the public certificate.
The browser must support Web Locks to coordinate authentication across tabs.

The browser retains `notes.user` as the local data owner and uses `notes.session` as an offline
session generation. Legacy `notes.token` is not used and is removed when a session is invalidated or
a user signs in. IndexedDB also records its owner atomically; adopting ownerless data clears its
sync cursor but preserves local changes. Logout and session expiration preserve local notes,
including unsynced changes. Sign back in as the same user to sync them, or explicitly choose
“Remove local notes” on the sign-in screen to delete them before using another account. Sync also
sends the cached owner ID so an account change in another tab cannot upload local edits to the wrong account.
If the cached owner is missing but local data exists, the user must confirm the account before
syncing; otherwise a previous client clearing its session could associate notes with the wrong user.
An open workspace pins its owner and session generation, rejects stale writes and syncs, and
requires a reload when another tab changes the session. Logout waits for already-started local
writes before releasing the authentication lock. Editor changes are written immediately so an
unmount cannot discard a pending debounce.

If server logout fails, the user may lock the local workspace instead. This hides notes and stops
sync but does not revoke the server cookie or encrypt notes on disk; signing back in requires a
connection. Database recovery requires confirmation and checks the session under the auth lock
before deleting local data.
Signed-in recovery rotates the local session generation under that lock so old tabs cannot apply
in-flight sync responses to the newly reset database.

The provider exposes a session ID and expiry alongside the public user. Event streams are bound to
that session, close on logout or expiry, and revalidate before notifications and heartbeats so
revocation by another server is observed.

## Account settings

The profile at the top of the sidebar opens an account dropdown. Settings is available only there
and opens the dedicated `#/settings` page, initially containing Profile and Security sections.
Keep this page extensible without adding placeholder controls for future account or organization features.

`POST /api/auth/profile` accepts only a display name (trimmed, 1–100 characters) and uses Better Auth's
existing `user.name`; no schema migration is required. Public users include `name`, while cached users
from older clients may omit it and fall back to their public email. Email remains read-only.
`POST /api/auth/change-password` requires the current password and an 8–256 character new password.
The adapter delegates verification and hashing to Better Auth, keeps existing sessions signed in,
and returns only `{ success: true }`, never provider tokens or internal email aliases.
Both routes use the existing origin, transport and rate-limit protections. They require a session
and an `X-Sheafly-User` header matching that session's owner; unrecognized input fields are not forwarded.

The client serializes account changes under `notes.auth` and checks the pinned workspace identity.
Updating a cached profile must not call `session.set`: it preserves `notes.session`, IndexedDB ownership,
notes and the sync cursor. Profile updates notify the current tab and other tabs without invalidating
their workspaces. The client refreshes `/api/me` on workspace open, window focus and reconnection so
other devices eventually see name changes. Failed refreshes have an explicit retry; offline notes
remain usable. Account mutations are never queued offline, and network failures are reported as
unconfirmed outcomes because the server may already have saved the change.

## Future cleanup

- Repoint the notes foreign key to `user` and remove `users` in a separately planned migration.
  Account for installations upgrading directly from older versions and preserve all note IDs.
- Remove the legacy verifier only when all remaining legacy credentials have been upgraded or an
  explicit account recovery policy exists for users who have not signed in.
- Any replacement auth provider must preserve the `AuthProvider` contract and existing user IDs,
  provide equivalent session and signup policy enforcement, and include a credential migration.
