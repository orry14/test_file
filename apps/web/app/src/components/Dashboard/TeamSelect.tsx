import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Check, ChevronDown } from 'lucide-react';

interface TeamSelectProps {
  teams: string[];
  value: string;
  onChange: (value: string) => void;
  /** Label for an "All" option pinned first — omit to require picking a specific team. */
  allLabel?: string;
  className?: string;
}

/**
 * Compact team picker — shared between the Overview filter row and the Teams
 * page switcher. Custom-styled to match PersonSearch/TeamSwitcher's dark
 * dropdown rather than a native `<select>` (which renders with the OS's own
 * chrome and looks out of place next to the rest of the filter row).
 */
export const TeamSelect: React.FC<TeamSelectProps> = ({ teams, value, onChange, allLabel, className }) => {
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

  const options = allLabel ? [{ key: 'All', label: allLabel }, ...teams.map((t) => ({ key: t, label: t }))] : teams.map((t) => ({ key: t, label: t }));
  const current = options.find((o) => o.key === value);

  const pick = (key: string) => {
    onChange(key);
    setOpen(false);
  };

  return (
    <div ref={rootRef} className={clsx('relative', className)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex min-w-32 items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/5 py-1.5 pl-3 pr-2.5 text-[13px] text-text-primary transition-colors hover:bg-white/[0.08] focus:border-primary-border focus:outline-none"
      >
        <span className="truncate">{current?.label ?? value}</span>
        <ChevronDown size={13} className={clsx('shrink-0 text-text-muted transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute left-0 top-full z-20 mt-1.5 max-h-72 w-full min-w-max overflow-y-auto rounded-xl border border-white/10 bg-card-elevated p-1.5 shadow-xl"
        >
          {options.map((o) => {
            const isActive = o.key === value;
            return (
              <button
                key={o.key}
                type="button"
                role="option"
                aria-selected={isActive}
                onClick={() => pick(o.key)}
                className={clsx(
                  'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left n-label-medium transition-colors hover:bg-white/10',
                  isActive ? 'bg-white/5 text-text-primary' : 'text-text-secondary',
                )}
              >
                <span className="truncate">{o.label}</span>
                {isActive && <Check size={14} className="shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default TeamSelect;
