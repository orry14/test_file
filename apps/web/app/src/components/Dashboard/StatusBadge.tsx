import React from 'react';
import clsx from 'clsx';
import type { MemberStatus } from '@appTypes/models';
import { STATUS_META } from './statusMeta';

interface StatusBadgeProps {
  status: MemberStatus;
  className?: string;
}

/** Tinted pill + dot. Colours come from statusMeta so every surface stays consistent. */
export const StatusBadge: React.FC<StatusBadgeProps> = ({ status, className }) => {
  const meta = STATUS_META[status];
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 n-label-medium',
        className,
      )}
      style={{ backgroundColor: meta.bg, border: `1px solid ${meta.border}`, color: meta.color }}
    >
      <span
        className="h-1.5 w-1.5 rounded-full"
        style={{ backgroundColor: meta.color }}
        aria-hidden
      />
      {meta.label}
    </span>
  );
};
