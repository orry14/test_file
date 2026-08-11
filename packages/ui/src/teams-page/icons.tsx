import React from 'react';

// Inlined lucide outlines — the two apps carry incompatible lucide majors, so
// the package draws its own.

interface IconProps {
  size?: number;
  className?: string;
}

const base = (size: number, className: string | undefined, children: React.ReactNode) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden
  >
    {children}
  </svg>
);

export const UsersIcon: React.FC<IconProps> = ({ size = 16, className }) =>
  base(
    size,
    className,
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx={9} cy={7} r={4} />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </>,
  );

export const UserCheckIcon: React.FC<IconProps> = ({ size = 16, className }) =>
  base(
    size,
    className,
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx={9} cy={7} r={4} />
      <path d="m16 11 2 2 4-4" />
    </>,
  );

export const UserPlusIcon: React.FC<IconProps> = ({ size = 16, className }) =>
  base(
    size,
    className,
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx={9} cy={7} r={4} />
      <path d="M19 8v6" />
      <path d="M22 11h-6" />
    </>,
  );

export const MailIcon: React.FC<IconProps> = ({ size = 16, className }) =>
  base(
    size,
    className,
    <>
      <rect width={20} height={16} x={2} y={4} rx={2} />
      <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
    </>,
  );

export const PlusIcon: React.FC<IconProps> = ({ size = 16, className }) =>
  base(
    size,
    className,
    <>
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </>,
  );

export const TrashIcon: React.FC<IconProps> = ({ size = 15, className }) =>
  base(
    size,
    className,
    <>
      <path d="M3 6h18" />
      <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
      <line x1={10} x2={10} y1={11} y2={17} />
      <line x1={14} x2={14} y1={11} y2={17} />
    </>,
  );

export const PencilIcon: React.FC<IconProps> = ({ size = 12, className }) =>
  base(
    size,
    className,
    <>
      <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
      <path d="m15 5 4 4" />
    </>,
  );

export const XIcon: React.FC<IconProps> = ({ size = 15, className }) =>
  base(
    size,
    className,
    <>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </>,
  );

export const CheckIcon: React.FC<IconProps & { strokeWidth?: number }> = ({
  size = 13,
  className,
  strokeWidth = 3,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden
  >
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

export const SearchIcon: React.FC<IconProps> = ({ size = 15, className }) =>
  base(
    size,
    className,
    <>
      <circle cx={11} cy={11} r={8} />
      <path d="m21 21-4.3-4.3" />
    </>,
  );

export const AlertTriangleIcon: React.FC<IconProps> = ({ size = 15, className }) =>
  base(
    size,
    className,
    <>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </>,
  );

export const SpinnerIcon: React.FC<IconProps> = ({ size = 15, className }) =>
  base(size, `animate-spin${className ? ` ${className}` : ''}`, <path d="M21 12a9 9 0 1 1-6.219-8.56" />);

export const ChevronDownIcon: React.FC<IconProps> = ({ size = 13, className }) =>
  base(size, className, <path d="m6 9 6 6 6-6" />);
