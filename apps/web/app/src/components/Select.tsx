import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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

/** Row height estimate for the flip-above decision, before the menu has rendered. */
const OPTION_ROW_PX = 32;
const MENU_MAX_PX = 288; // matches max-h-72

/**
 * Custom dark dropdown — replaces native `<select>`, which renders with the
 * OS's own chrome (blue highlight, plain look) and clashes with this theme.
 * One shared trigger+panel behavior; callers own the trigger's exact box
 * style via `triggerClassName`/`triggerStyle`, so this covers everything
 * from a flat filter dropdown to a colored status/priority pill.
 *
 * The open panel is PORTALED to document.body with fixed positioning: rendered
 * in-flow it gets clipped by any scrolling ancestor (the Teams member list,
 * the create-task modal), which cut menus off mid-option. Fixed coordinates
 * come from the trigger's rect; capture-phase scroll + resize listeners keep
 * the panel glued to the trigger, and it flips above when the viewport below
 * can't fit it.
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
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<React.CSSProperties | null>(null);

  const place = () => {
    const r = rootRef.current?.getBoundingClientRect();
    if (!r) return;
    const estimated = Math.min(MENU_MAX_PX, options.length * OPTION_ROW_PX + 12);
    const spaceBelow = window.innerHeight - r.bottom;
    const flip = spaceBelow < estimated + 8 && r.top > spaceBelow;
    setPos({
      position: 'fixed',
      left: Math.max(8, Math.min(r.left, window.innerWidth - 8 - r.width)),
      minWidth: r.width,
      width: 'max-content',
      maxWidth: `calc(100vw - 16px)`,
      ...(flip
        ? { bottom: window.innerHeight - r.top + 6 }
        : { top: r.bottom + 6 }),
    });
  };

  useLayoutEffect(() => {
    if (open) place();
    else setPos(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onClickOutside = (e: MouseEvent) => {
      const t = e.target as Node;
      // The panel lives in a body portal, outside rootRef — both must count as inside.
      if (rootRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    // Capture phase: scrolls inside any ancestor container move the trigger too.
    const onScroll = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return; // scrolling the options
      place();
    };
    document.addEventListener('mousedown', onClickOutside);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', onClickOutside);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

      {open && pos &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={pos}
            className="z-[60] max-h-72 overflow-y-auto rounded-xl border border-white/10 bg-card-elevated p-1.5 shadow-xl"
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
          </div>,
          document.body,
        )}
    </div>
  );
};

export default Select;
