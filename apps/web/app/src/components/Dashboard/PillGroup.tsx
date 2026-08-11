import clsx from 'clsx';

interface PillGroupProps<T extends string | number> {
  options: { key: T; label: string }[];
  active: T;
  onChange: (value: T) => void;
}

/** Generic segmented control — the shared primitive behind every pill-style filter in the dashboard. */
export function PillGroup<T extends string | number>({ options, active, onChange }: PillGroupProps<T>) {
  return (
    <div className="nav-pill-container flex-wrap">
      {options.map((opt) => (
        <button
          key={opt.key}
          type="button"
          onClick={() => onChange(opt.key)}
          className={clsx(
            'rounded-full px-3 py-1.5 n-label-medium transition-colors',
            active === opt.key ? 'nav-pill-active text-text-primary' : 'text-text-secondary hover:text-text-primary',
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export default PillGroup;
