import React from 'react';
import clsx from 'clsx';
import { Check, Sparkles, type LucideIcon } from 'lucide-react';
import type { ActionItem } from '@appTypes/models';

interface ActionItemListProps {
  items: ActionItem[];
  onToggle: (id: string) => void;
  title?: string;
  icon?: LucideIcon;
}

/** Checkable list of AI-generated action items (AUT-1/AUT-3). Local, non-punitive framing. Reusable for any source (twin, email, ...). */
export const ActionItemList: React.FC<ActionItemListProps> = ({
  items,
  onToggle,
  title = 'Action items',
  icon: Icon = Sparkles,
}) => {
  const open = items.filter((i) => !i.done).length;

  return (
    <div className="rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Icon size={16} className="text-primary-light" />
          <h2 className="n-h4 text-text-primary">{title}</h2>
        </div>
        <span className="n-label-medium text-text-muted">{open} open</span>
      </div>

      <ul className="space-y-2">
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onToggle(item.id)}
              className="flex w-full items-start gap-3 rounded-xl border border-white/[0.06] bg-white/[0.03] p-3 text-left transition-colors hover:bg-white/[0.06]"
            >
              <span
                className={clsx(
                  'mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border transition-colors',
                  item.done
                    ? 'border-success-border bg-success-bg text-success'
                    : 'border-white/20 text-transparent',
                )}
              >
                <Check size={12} strokeWidth={3} />
              </span>

              <span className="min-w-0 flex-1">
                <span
                  className={clsx(
                    'block n-p3',
                    item.done ? 'text-text-muted line-through' : 'text-text-primary',
                  )}
                >
                  {item.title}
                </span>
                <span className="mt-1 flex items-center gap-2 n-label-regular text-text-muted">
                  <span className="uppercase tracking-wide">via {item.source}</span>
                  <span aria-hidden>·</span>
                  <span>Due {item.due}</span>
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};
