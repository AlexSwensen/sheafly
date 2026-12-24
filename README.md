# 📝 Sheafly

<img width="1844" height="899" alt="Sheafly app after login" src="https://github.com/user-attachments/assets/539f59df-c66a-4b8d-ab02-1b0bb033a2f6" />

A Notion-style notes app with **cloud sync across your devices** and **instant full-text search**. Self-hosted: one small Node server with a SQLite database, run with Docker.

## Features

- **Block editor**: headings, bulleted, numbered and to-do lists, quotes, code blocks, dividers, links and highlights
  - Type `/` for the command menu; Markdown shortcuts work (`#`, `-`, `1.`, `[ ]`, `>`, ` ``` `)
  - Select text to get a formatting toolbar
- **Nested pages**: a sidebar page tree with drag-and-drop, breadcrumbs, sub-pages, emoji icons and favorites
- **Search** (`Ctrl/⌘ K`): fuzzy, typo-tolerant, prefix search across titles and content, with highlighted snippets. It runs locally, so it's instant and works offline.
- **Cloud sync**: changes sync automatically and appear live on your other open devices (Server-Sent Events)
- **Offline-first**: notes live in IndexedDB, so you can edit offline and changes sync when you reconnect. It can be installed as an app (PWA) on desktop, iOS and Android.
- **Trash**: restore pages, or delete them permanently
- **Account settings**: click your profile at the top of the sidebar, then **Settings**, to change
  your display name or password. Account changes require a connection; password changes keep
  existing sessions signed in and leave local notes untouched.
- Light and dark mode, responsive mobile layout

Contributions are welcome: bug reports, ideas and pull requests all help. See [Contributing](#contributing).

## Quick start (Docker)

```bash
docker compose up -d --build
```

Sheafly serves HTTPS on port 3000. Set `TLS_HOST` in `docker-compose.yml` to the IP address or
hostname you will use, then run `docker compose up -d` to recreate the container with that setting.
Before opening `https://<TLS_HOST>:3000`, install and trust the generated `tls-ca.crt` on each device,
as described below. Create your account, then
set `ALLOW_SIGNUP: "false"` and run `docker compose up -d` so nobody else can register.

**Upgrading:** HTTPS replaces HTTP on the existing port. If you already use a TLS reverse proxy,
set `HTTPS_ENABLED=false` and `TRUST_PROXY=true` before upgrading to keep its HTTP backend working.

Data (the SQLite DB, signing key and local TLS certificates) is stored in the `notes-data` volume.
Back up all of `/data` with the server stopped (`docker compose stop`), so the database copy is
consistent. Keep both `secret.key` and `tls-ca.key` private.

### Using it on your other devices

Authentication, sync, and service workers require HTTPS on any host other than loopback
`localhost` (or `127.0.0.1`). A browser supporting Web Locks is also required.

On first startup, Sheafly creates a local certificate authority and a server certificate in the
data directory. Securely copy **only** `tls-ca.crt` to each device and install it as a trusted
root certificate using that device's certificate settings. Some browsers require their own trust
store; iOS also requires enabling full trust for the installed root. A certificate warning is not
a substitute for trusting the root: the browser must recognize the connection as secure.
Never share `tls-ca.key`: anyone with it can issue certificates trusted by those devices.
For Docker Compose, copy the public certificate out with
`docker compose cp sheafly:/data/tls-ca.crt ./sheafly-ca.crt`.
The Docker image includes OpenSSL; non-Docker server installations need it available on `PATH`.

The server certificate covers `TLS_HOST`, `localhost`, `127.0.0.1`, and `::1`. If the LAN address
changes, update `TLS_HOST` and restart the server with the new setting; Sheafly regenerates the
server certificate using the same CA. With Docker Compose, run `docker compose up -d` after editing
`docker-compose.yml`: `docker compose restart` does not apply changed environment settings.
Devices already trusting that CA do not need to repeat the trust setup. The server also renews the
certificate automatically before it expires, without restarting. The local CA itself expires after
10 years; replacing it requires devices to trust the new CA. Changing the IP, hostname,
scheme, or port changes the browser origin: sync unsaved changes at the old URL first, because
IndexedDB notes and pending edits do not move automatically.

Alternatively, an existing TLS reverse proxy can terminate HTTPS, for example [Caddy](https://caddyserver.com):

```
notes.example.com {
    reverse_proxy localhost:3000
}
```

For a TLS reverse proxy, set `HTTPS_ENABLED: "false"` and `TRUST_PROXY: "true"` so the proxy can
connect over HTTP and the server recognizes the public HTTPS connection. Or, for a private setup,
use [Tailscale](https://tailscale.com) with `tailscale serve 3000` and the same settings. Open the
proxy's HTTPS URL, not the backend's HTTP URL.

Restrict direct access to the backend and ensure the proxy replaces forwarded headers supplied by
clients. Then open the HTTPS URL on your phone and choose **Add to Home Screen** or **Install app**.

### Configuration

| Variable        | Default                                              | Description                                                                                        |
| --------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `PORT`          | `3000`                                               | Server port (HTTPS by default)                                                                     |
| `HOST`          | `0.0.0.0`                                            | Address the server listens on                                                                      |
| `HTTPS_ENABLED` | `true`                                               | Set to `false` only behind a trusted TLS reverse proxy or for local development                    |
| `TLS_HOST`      | `localhost`                                          | IP address or hostname used to access HTTPS; apply changes by restarting with the new setting      |
| `DATA_DIR`      | `/data` (Docker), `apps/server/data`                 | Where `notes.db` and `secret.key` live                                                             |
| `STATIC_DIR`    | `/app/apps/client/dist` (Docker), `apps/client/dist` | Built client files to serve                                                                        |
| `ALLOW_SIGNUP`  | `true`                                               | `false` disables new accounts. The first account can always be created.                            |
| `AUTH_SECRET`   | auto-generated in `DATA_DIR`                         | Secret used to sign authentication cookies                                                         |
| `TRUST_PROXY`   | `false`                                              | Set `true` behind a trusted reverse proxy for HTTPS cookies and real client IP rate limits         |
| `PUID` / `PGID` | `1000` / `1000`                                      | User and group the server runs as. `/data` is chowned to them on start (use `99`/`100` on Unraid). |

Before upgrading from the legacy authentication system, sync every device at its existing URL,
then stop the server and back up all of `/data`. IndexedDB is specific to the exact scheme,
hostname and port: notes and pending edits stored at an old HTTP URL will not appear at the new
HTTPS URL, and the upgraded server does not allow remote HTTP sync. Existing users must
sign in again with their current password; their password hash is upgraded on successful login.
Local notes remain on the device at their original URL. Rolling back requires the backup and separate recovery of
subsequent changes.

Logging out preserves local notes and unsynced changes. Sign back in with the same account to sync
them, or choose **Remove local notes** on the sign-in screen to erase them before switching accounts.
If the server cannot be reached, you can lock the local workspace instead. This does not revoke the
server session, which may remain valid until it expires, or encrypt notes stored on the device.

### Prebuilt images and Unraid

Every release publishes a multi-arch image (amd64 and arm64) to `ghcr.io/alexswensen/sheafly`, and to Docker Hub when that's configured (see below). Images are tagged with the version (`1.4.2`, `1.4`, `1`) and `latest`. To use one instead of building locally, replace `build: .` with `image: ghcr.io/alexswensen/sheafly:1` in `docker-compose.yml`.

### Unraid

This app is available to install in the Unraid [Community Applications](https://ca.unraid.net/apps/sheafly-0g6xu8f06njcmj) plugin.

#### Unraid Manual Install

1. Copy the template into Unraid's user templates folder. From the Unraid terminal (**>\_** in the top right):

   ```bash
   wget -O /boot/config/plugins/dockerMan/templates-user/my-sheafly.xml \
     https://raw.githubusercontent.com/AlexSwensen/unraid-community-apps/main/templates/sheafly.xml
   ```

   The template is maintained in [AlexSwensen/unraid-community-apps](https://github.com/AlexSwensen/unraid-community-apps). The file name must start with `my-`.

2. On the **Docker** tab, click **Add Container** and pick **sheafly** under **User templates** in the **Template** dropdown.
3. Check the port and data path (default `/mnt/user/appdata/sheafly`), then click **Apply**.

Enter the Unraid host IP shown in the Web UI link as **HTTPS address**. After startup, securely copy
`tls-ca.crt` from the appdata folder to each device and install it as a trusted root certificate.
If you use a hostname instead, open that hostname directly; it must match **HTTPS address**. For an
external TLS proxy, disable **Built-in HTTPS**, enable **Trust proxy**, and use the proxy's HTTPS URL.

The template uses the `latest` tag, so Unraid's **Check for updates** on the Docker tab flags each new stable release (pre-releases are never tagged `latest`). This needs the GHCR package to be public: GitHub creates it as private, so change it under **Packages → sheafly → Package settings → Change visibility**. Otherwise Unraid shows the update status as "not available". To stay on one major version, set the repository to `ghcr.io/alexswensen/sheafly:1` instead. To install updates automatically, add the **Auto Update Applications** plugin from Community Applications and enable it for the container.

#### Publishing to Docker Hub

The Publish workflow pushes to Docker Hub too once these are set in the GitHub repo (**Settings → Secrets and variables → Actions**):

- **Variable** `DOCKERHUB_USERNAME`: your Docker Hub username (the image becomes `<username>/sheafly`)
- **Secret** `DOCKERHUB_TOKEN`: a Docker Hub [access token](https://app.docker.com/settings/personal-access-tokens) with _Read, Write, and Delete_ access

## Development

Requires Node 26+ and npm 12+. The server runs TypeScript natively, with no build step. This is an [npm workspaces](https://docs.npmjs.com/cli/using-npm/workspaces) monorepo: run every command from the repo root, and there is a single `package-lock.json`.

```bash
npm install          # installs all workspaces
npm run dev          # runs both, with the API on :3001 instead of :3000
npm run dev:server   # API on :3000
npm run dev:client   # Vite on :5173 (proxies /api to :3000)
npm test             # all tests (client: Vitest, server: node:test)
npm run test:coverage # tests with coverage reports in apps/*/coverage
npm run typecheck    # type-check every workspace
npm run lint         # lint every workspace (oxlint)
npm run format:check # check formatting (prettier)
npm run format       # rewrite formatting (prettier)
```

Development servers use HTTP by default so Vite can proxy API requests. `HTTPS_ENABLED=true` can
override this for the standalone server; the Vite proxy must then be configured for HTTPS separately.

To add a dependency to one app, target its workspace: `npm install <pkg> -w @sheafly/client`.

## Releases

Versions are worked out by [semantic-release](https://semantic-release.gitbook.io), but nothing ships until you say so. When a push to `main` passes CI and contains releasable commits, it:

1. picks the next version from the commit messages,
2. bumps every `package.json`, updates `CHANGELOG.md`, and commits that as `chore(release): x.y.z`,
3. tags `vx.y.z` and creates a **draft** GitHub release with the notes.

To ship it, open the draft under **Releases**, edit the notes if you like, and click **Publish release**. That triggers the Publish workflow, which builds the Docker image and pushes it to GHCR.

semantic-release counts versions by git tag, not by whether a release was published. So if you haven't published a draft yet, the next releasable push still makes a new draft with a higher version. Publish the newest one, and delete older drafts you don't want.

`main` is protected by a ruleset: changes go through a pull request with the Lint & typecheck, Server tests, Client tests, Build and Commit messages checks passing (merge or rebase; squash is off because PR titles aren't linted). Force-pushes and deletion are blocked. The release job pushes its version commit with a deploy key (secret `RELEASE_DEPLOY_KEY`), the only actor allowed to bypass the ruleset.

Commit messages must follow [Conventional Commits](https://www.conventionalcommits.org). A git hook checks them locally (installed by `npm install`), and CI checks them on pull requests.

| Commit                                           | Release           |
| ------------------------------------------------ | ----------------- |
| `fix: …`, `perf: …`                              | patch (1.0.**1**) |
| `feat: …`                                        | minor (1.**1**.0) |
| `feat!: …` or a `BREAKING CHANGE:` footer        | major (**2**.0.0) |
| `docs:`, `chore:`, `test:`, `refactor:`, `ci:` … | no release        |

The running version is shown at the bottom of the sidebar and returned by `GET /api/health`.

## How sync works

- Every note is a document with an `updatedAt` timestamp. The client writes to IndexedDB (Dexie) first and marks the note `dirty`.
- The sync engine `POST /api/sync`s the dirty notes together with the last server sequence number it has seen. The server applies them with **last-writer-wins per note**, then returns everything changed since that sequence (paginated).
- The server pushes a `change` event over SSE to your other connected devices, and they pull immediately. Clients also sync on startup, on reconnect, when the tab regains focus, and every 60 seconds.
- Deletions are tombstones (`purged`), so they propagate to every device.

## Project layout

```
apps/
  server/                 @sheafly/server: Fastify API, also serves the built client
    src/
      index.ts            entry point: load config, open the DB, start listening
      config.ts           every environment variable is read here
      app.ts              buildApp(): creates Fastify and registers the routes
      sse.ts              tracks open live-update connections per user
      tls.ts              creates and renews the local CA and HTTPS certificate
      routes/             one file per API area: auth, sync, events (SSE), static files
    test/                 API tests (node:test)
  client/                 @sheafly/client: React PWA (Vite)
    src/
      main.tsx            entry point
      App.tsx             top-level layout and routing
      components/         UI: sidebar, page view, search palette, trash, login
      editor/             TipTap editor and the "/" command menu
      hooks/              React hooks (routing, theme, note tree)
      lib/                non-UI logic: API client, IndexedDB, note actions, sync, search
packages/
  auth/                   @sheafly/auth: provider-neutral auth interface and Better Auth adapter
  db/                     @sheafly/db: Drizzle ORM schema, migrations, connection logic
  shared/                 @sheafly/shared: TypeScript types used by both apps (Note, API requests/responses)
```

`@sheafly/shared` contains only types, so it has no build step and adds nothing to the server at runtime. If you change the shape of a note or an API response, change it there and both apps will flag what needs updating (`npm run typecheck`).

## Contributing

Contributions of any size are welcome, from fixing a typo to building a new feature. You don't need to be an expert to help.

- **Found a bug or have an idea?** [Open an issue](https://github.com/AlexSwensen/sheafly/issues). Steps to reproduce, screenshots and your browser/device make bugs much easier to fix.
- **Want to write code?** Look for open issues, or open one first for larger changes so we can agree on the approach before you put in the work.

To send a pull request:

1. Fork the repo and create a branch from `main`.
2. Set up the project as described in [Development](#development).
3. Make your change and add or update tests next to the code you touched.
4. Run `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test:coverage` and `npm run build`. CI runs these too, plus a Docker build and a check that
   database schema changes come with a migration.
5. Use [Conventional Commits](https://www.conventionalcommits.org) for your commit messages (see [Releases](#releases)), then open the pull request against `main`.

[AGENTS.md](AGENTS.md) summarizes the project conventions (styling, database migrations, identifiers that must not be renamed), so it's worth a quick read before your first change.
