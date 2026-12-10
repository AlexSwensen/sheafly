import { useEffect, useRef, useState } from 'react';
import type { User } from '../lib/api';

export function ProfileMenu({ user, onSettings }: { user: User | null; onSettings: () => void }) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const settings = useRef<HTMLButtonElement>(null);
  const name = user?.name || user?.email || 'Sheafly';

  useEffect(() => {
    if (!open) return;
    settings.current?.focus();
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target))
        setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  return (
    <div
      className="relative min-w-0 flex-1"
      ref={container}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          setOpen(true);
          settings.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="flex items-center gap-2 w-full min-w-0 p-1 rounded text-fg font-medium hover:bg-hover"
        aria-label={`Account menu for ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? 'profile-menu' : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="size-[22px] rounded bg-accent text-white grid place-items-center text-xs shrink-0">
          {name[0]?.toUpperCase()}
        </span>
        <span className="truncate" title={name}>
          {name}
        </span>
        <span aria-hidden="true" className="ml-auto text-faint">
          ▾
        </span>
      </button>
      {open && (
        <div
          id="profile-menu"
          role="menu"
          aria-label="Account"
          className="absolute left-0 top-full mt-1 z-70 w-[240px] max-w-[75vw] rounded-lg border border-line bg-elevated shadow-pop p-1"
        >
          <div className="px-2.5 py-2 border-b border-line mb-1">
            <div className="font-medium text-fg truncate">{name}</div>
            <div className="text-xs text-muted truncate">{user?.email}</div>
          </div>
          <button
            ref={settings}
            type="button"
            role="menuitem"
            className="flex items-center gap-2 w-full text-left px-2.5 py-2 rounded text-fg hover:bg-hover focus:bg-hover"
            onClick={() => {
              setOpen(false);
              trigger.current?.focus();
              onSettings();
            }}
          >
            <span aria-hidden="true">⚙</span> Settings
          </button>
        </div>
      )}
    </div>
  );
}
