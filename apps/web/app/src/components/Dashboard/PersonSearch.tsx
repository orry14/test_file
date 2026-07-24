import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Search } from 'lucide-react';
import type { TeamMember } from '@appTypes/models';
import { UserAvatar } from '@components/UserAvatar';

interface PersonSearchProps {
  members: TeamMember[]; // all 36
  search: string;
  onSearchChange: (value: string) => void;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}

/**
 * The one search control: a compact input that both filters the page's
 * attention/roster lists as you type and opens a small dropdown ("All 36" +
 * matching people) to jump straight to someone. No second search box.
 */
export const PersonSearch: React.FC<PersonSearchProps> = ({
  members,
  search,
  onSearchChange,
  selectedId,
  onSelect,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClickOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, [open]);

  const q = search.trim().toLowerCase();
  const filtered = q
    ? members.filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          m.role.toLowerCase().includes(q) ||
          m.currentTask.toLowerCase().includes(q),
      )
    : members;

  const pick = (id: string | null) => {
    onSelect(id);
    onSearchChange('');
    setOpen(false);
  };

  return (
    <div ref={rootRef} className="relative w-full sm:w-60">
      <div className="relative">
        <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
        <input
          value={search}
          onChange={(e) => {
            onSearchChange(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          placeholder="Search or find a person…"
          aria-label="Search or find a person"
          className="w-full rounded-xl border border-white/10 bg-white/5 py-1.5 pl-8 pr-3 text-[13px] text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:bg-white/[0.08] focus:outline-none"
        />
      </div>

      {open && (
        <div className="absolute left-0 right-0 top-full z-20 mt-1.5 max-h-72 overflow-y-auto rounded-xl border border-white/10 bg-card-elevated p-1.5 shadow-xl">
          <button
            type="button"
            onClick={() => pick(null)}
            className={clsx(
              'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left n-label-medium transition-colors hover:bg-white/10',
              !selectedId ? 'bg-white/5 text-text-primary' : 'text-text-secondary',
            )}
          >
            All 36
          </button>

          {filtered.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => pick(m.id)}
              className={clsx(
                'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-white/10',
                selectedId === m.id && 'bg-white/5',
              )}
            >
              <UserAvatar name={m.name} avatarUrl={m.avatarUrl} size={20} />
              <span className="min-w-0 flex-1 truncate n-label-medium text-text-primary">{m.name}</span>
              <span className="shrink-0 truncate n-label-regular text-text-muted">{m.role}</span>
            </button>
          ))}

          {filtered.length === 0 && <p className="px-2.5 py-1.5 n-label-regular text-text-muted">No matches.</p>}
        </div>
      )}
    </div>
  );
};

export default PersonSearch;
