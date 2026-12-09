import { useCallback, useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type LocalNote } from './lib/db';
import { api, isCurrentSession, session, withAuthLock, type SessionIdentity } from './lib/api';
import { pinWorkspace } from './lib/notes';
import { syncEngine } from './lib/sync';
import { searchIndex } from './lib/search';
import { useHash, navigate } from './hooks/useHash';
import { useTheme } from './hooks/useTheme';
import { useNoteTree } from './hooks/useNoteTree';
import { Auth } from './components/Auth';
import { Sidebar } from './components/Sidebar';
import { PageView } from './components/PageView';
import { SearchPalette } from './components/SearchPalette';
import { Trash } from './components/Trash';
import { Home } from './components/Home';
import { DatabaseError } from './components/DatabaseError';

const NO_NOTES: LocalNote[] = [];

async function logout(identity: SessionIdentity, onLoggedOut: () => void) {
  try {
    await withAuthLock(() => logoutLocked(identity, onLoggedOut));
  } catch (error) {
    alert(error instanceof Error ? error.message : String(error));
  }
}

async function logoutLocked(identity: SessionIdentity, onLoggedOut: () => void) {
  if (!isCurrentSession(identity))
    throw new Error('This workspace session has changed. Reload before logging out.');
  const unsynced = await db.notes.where('dirty').equals(1).count();
  if (
    unsynced &&
    !confirm(
      `${unsynced} change(s) haven't synced yet. They will remain on this device until you sign in again. Log out?`,
    )
  )
    return;
  try {
    await api('/api/auth/logout', {}, undefined, AbortSignal.timeout(10_000));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      !confirm(
        `Server logout failed: ${message}. Your server session may still be active. Lock this device instead? Local notes and unsynced changes will remain on this device.`,
      )
    )
      return;
  }
  syncEngine.stop();
  if (!isCurrentSession(identity))
    throw new Error('This workspace session has changed. Reload before logging out.');
  session.invalidate();
  onLoggedOut();
  await db.transaction('rw', db.notes, db.meta, async () => {});
  window.location.hash = '';
  window.location.reload();
}

function Workspace({
  identity,
  onLoggedOut,
}: {
  identity: SessionIdentity;
  onLoggedOut: () => void;
}) {
  const hash = useHash();
  const [theme, toggleTheme] = useTheme();
  const [searchOpen, setSearchOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 768);
  const [expanded, setExpandedState] = useState<Set<string>>(
    () => new Set(JSON.parse(localStorage.getItem('notes.expanded') ?? '[]') as string[]),
  );
  const setExpanded = useCallback((fn: (s: Set<string>) => Set<string>) => {
    setExpandedState((s) => {
      const next = fn(s);
      localStorage.setItem('notes.expanded', JSON.stringify([...next]));
      return next;
    });
  }, []);

  const notes = useLiveQuery(() => db.notes.toArray(), []) ?? NO_NOTES;
  const { byId, tree, favorites, dirtyCount } = useNoteTree(notes);

  useEffect(() => searchIndex.update(notes), [notes]);

  useEffect(() => {
    syncEngine.onUnauthorized = () => {
      session.invalidate();
      window.location.reload();
    };
    syncEngine.start(identity);
    return () => syncEngine.stop();
  }, [identity]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((o) => !o);
      } else if (mod && e.key === '\\') {
        e.preventDefault();
        setSidebarOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const pageMatch = hash.match(/^#\/p\/([\w-]+)/);
  const currentId = pageMatch?.[1] ?? null;
  const route = pageMatch ? 'page' : hash === '#/trash' ? 'trash' : 'home';
  const current = currentId ? byId.get(currentId) : undefined;

  // Reveal the current page in the sidebar tree.
  useEffect(() => {
    if (!current) return;
    const ancestors: string[] = [];
    for (
      let p = current.parentId ? byId.get(current.parentId) : undefined;
      p;
      p = p.parentId ? byId.get(p.parentId) : undefined
    ) {
      if (ancestors.includes(p.id)) break;
      ancestors.push(p.id);
    }
    if (ancestors.some((id) => !expanded.has(id)))
      setExpanded((s) => new Set([...s, ...ancestors]));
  }, [current, byId, expanded, setExpanded]);

  const go = (h: string) => {
    navigate(h);
    if (window.innerWidth <= 768) setSidebarOpen(false);
  };

  let main;
  if (route === 'trash') main = <Trash notes={notes} byId={byId} onNavigate={go} />;
  else if (route === 'page' && current && !current.purged)
    main = (
      <PageView
        note={current}
        byId={byId}
        subpages={tree.get(current.id) ?? NO_NOTES}
        onNavigate={go}
      />
    );
  else if (route === 'page')
    main = (
      <div className="min-h-full grid place-items-center text-muted">
        {current?.purged ? 'This page was permanently deleted.' : 'Page not found.'}
      </div>
    );
  else main = <Home notes={notes} onNavigate={go} onSearch={() => setSearchOpen(true)} />;

  return (
    <div
      className="group/app flex h-full overflow-hidden"
      data-sidebar={sidebarOpen ? 'open' : 'closed'}
    >
      {sidebarOpen && (
        <div
          className="hidden max-md:block fixed inset-0 z-55 bg-[rgba(15,15,15,0.4)]"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      {sidebarOpen && (
        <Sidebar
          tree={tree}
          favorites={favorites}
          currentId={currentId}
          route={route}
          user={session.user}
          dirtyCount={dirtyCount}
          theme={theme}
          onToggleTheme={toggleTheme}
          onNavigate={go}
          onSearch={() => setSearchOpen(true)}
          onLogout={() => logout(identity, onLoggedOut)}
          onClose={() => setSidebarOpen(false)}
          expanded={expanded}
          setExpanded={setExpanded}
        />
      )}
      <main className="flex-1 min-w-0 overflow-y-auto relative">
        {!sidebarOpen && (
          <button
            className="icon-btn absolute top-2 left-2 z-5"
            title="Open sidebar (Ctrl+\)"
            onClick={() => setSidebarOpen(true)}
          >
            ☰
          </button>
        )}
        {main}
      </main>
      {searchOpen && (
        <SearchPalette
          notes={notes}
          byId={byId}
          onNavigate={go}
          onClose={() => setSearchOpen(false)}
        />
      )}
    </div>
  );
}

/** Opens the local database before showing the workspace, so open failures get a recovery screen. */
function LocalDataGate({
  identity,
  onChanged,
  onLoggedOut,
}: {
  identity: SessionIdentity;
  onChanged: () => void;
  onLoggedOut: () => void;
}) {
  const [state, setState] = useState<
    { status: 'opening' | 'ready' } | { status: 'error'; error: unknown }
  >({
    status: 'opening',
  });

  useEffect(() => {
    let cancelled = false;
    db.open().then(
      () => {
        if (cancelled) return;
        if (!isCurrentSession(identity)) return onChanged();
        pinWorkspace(identity);
        setState({ status: 'ready' });
      },
      (error: unknown) => !cancelled && setState({ status: 'error', error }),
    );
    return () => {
      cancelled = true;
    };
  }, [identity, onChanged]);

  if (state.status === 'error') return <DatabaseError error={state.error} identity={identity} />;
  return state.status === 'ready' ? (
    <Workspace identity={identity} onLoggedOut={onLoggedOut} />
  ) : null;
}

export default function App() {
  const [identity, setIdentity] = useState(() => session.identity);
  const [changed, setChanged] = useState(false);
  const onChanged = useCallback(() => setChanged(true), []);
  const onLoggedOut = useCallback(() => setIdentity(null), []);
  useEffect(() => {
    const check = () => {
      if (identity ? !isCurrentSession(identity) : !!session.identity) onChanged();
    };
    window.addEventListener('storage', check);
    check();
    return () => window.removeEventListener('storage', check);
  }, [identity, onChanged]);
  const authAvailable = window.isSecureContext && !!navigator.locks;
  return (
    <div className="flex flex-col h-full">
      {!authAvailable && (
        <div
          role="alert"
          className="flex items-center gap-3 px-4 py-2 text-sm bg-mark text-fg border-b border-line"
        >
          <span className="flex-1">
            Authentication requires HTTPS and a browser that supports Web Locks. Use a reverse proxy
            with TLS or Tailscale.
          </span>
        </div>
      )}
      <div className="flex-1 min-h-0">
        {authAvailable &&
          (changed ? (
            <div role="alert" className="p-6 text-fg">
              The session changed in another tab. Reload to continue.
              <button className="link-btn ml-2" onClick={() => window.location.reload()}>
                Reload
              </button>
            </div>
          ) : identity ? (
            <LocalDataGate identity={identity} onChanged={onChanged} onLoggedOut={onLoggedOut} />
          ) : (
            <Auth onAuthed={() => setIdentity(session.identity)} />
          ))}
      </div>
    </div>
  );
}
