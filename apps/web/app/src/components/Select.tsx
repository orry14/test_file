import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  ariaLabel?: string;
  /** Trigger box styling — defaults to the flat "filter dropdown" look. */
  triggerClassName?: string;
  triggerStyle?: React.CSSProperties;
  /** Optional icon at the trigger's leading edge (e.g. a role glyph) — tinted via `accentStyle`. */
  leadingIcon?: React.ReactNode;
  /** Tints the leading icon + chevron together (matches a colored-pill trigger). */
  accentStyle?: React.CSSProperties;
  className?: string;
}

const DEFAULT_TRIGGER =
  'w-full rounded-xl border border-white/10 bg-white/5 py-2.5 pl-4 pr-9 n-p3-medium text-text-primary transition-all hover:bg-white/[0.08] focus:border-primary-border focus:outline-none';

/**
 * Custom dark dropdown — replaces native `<select>`, which renders with the
 * OS's own chrome (blue highlight, plain look) and clashes with this theme.
 * One shared trigger+panel behavior; callers own the trigger's exact box
 * style via `triggerClassName`/`triggerStyle`, so this covers everything
 * from a flat filter dropdown to a colored status/priority pill.
 */
export const Select: React.FC<SelectProps> = ({
  value,
  onChange,
  options,
  ariaLabel,
  triggerClassName,
  triggerStyle,
  leadingIcon,
  accentStyle,
  className,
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

  const current = options.find((o) => o.value === value);

  return (
    <div ref={rootRef} className={clsx('relative shrink-0', className)}>
      {leadingIcon && (
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" style={accentStyle}>
          {leadingIcon}
        </span>
      )}

      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        className={clsx('flex items-center text-left transition-colors focus:outline-none', triggerClassName ?? DEFAULT_TRIGGER)}
        style={triggerStyle}
      >
        <span className="min-w-0 flex-1 truncate">{current?.label ?? value}</span>
      </button>

      <ChevronDown
        size={13}
        className={clsx(
          'pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-text-muted transition-transform',
          open && 'rotate-180',
        )}
        style={accentStyle}
      />

      {open && (
        <div
          role="listbox"
          className="absolute left-0 top-full z-30 mt-1.5 max-h-72 w-full min-w-max overflow-y-auto rounded-xl border border-white/10 bg-card-elevated p-1.5 shadow-xl"
        >
          {options.map((o) => {
            const isActive = o.value === value;
            return (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={isActive}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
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

export default Select;
