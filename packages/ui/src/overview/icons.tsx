import React from 'react';

// Inlined lucide outlines — the two apps carry incompatible lucide majors, so
// the package draws its own.

interface IconProps {
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}

const base = (
  size: number,
  className: string | undefined,
  style: React.CSSProperties | undefined,
  children: React.ReactNode,
) => (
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
    style={style}
    aria-hidden
  >
    {children}
  </svg>
);

export const SearchIcon: React.FC<IconProps> = ({ size = 14, className, style }) =>
  base(
    size,
    className,
    style,
    <>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </>,
  );

export const XIcon: React.FC<IconProps> = ({ size = 13, className, style }) =>
  base(
    size,
    className,
    style,
    <>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </>,
  );

export const CheckIcon: React.FC<IconProps> = ({ size = 14, className, style }) =>
  base(size, className, style, <path d="M20 6 9 17l-5-5" />);

export const ChevronDownIcon: React.FC<IconProps> = ({ size = 15, className, style }) =>
  base(size, className, style, <path d="m6 9 6 6 6-6" />);

export const ChevronRightIcon: React.FC<IconProps> = ({ size = 16, className, style }) =>
  base(size, className, style, <path d="m9 18 6-6-6-6" />);

export const MoreHorizontalIcon: React.FC<IconProps> = ({ size = 16, className, style }) =>
  base(
    size,
    className,
    style,
    <>
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
      <circle cx="5" cy="12" r="1" />
    </>,
  );

export const AlertTriangleIcon: React.FC<IconProps> = ({ size = 16, className, style }) =>
  base(
    size,
    className,
    style,
    <>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </>,
  );

export const BarChartIcon: React.FC<IconProps> = ({ size = 13, className, style }) =>
  base(
    size,
    className,
    style,
    <>
      <path d="M3 3v18h18" />
      <path d="M18 17V9" />
      <path d="M13 17V5" />
      <path d="M8 17v-3" />
    </>,
  );

export const UserMinusIcon: React.FC<IconProps> = ({ size = 15, className, style }) =>
  base(
    size,
    className,
    style,
    <>
      <path d="M2 21a8 8 0 0 1 13.292-6" />
      <circle cx="10" cy="8" r="5" />
      <line x1="22" x2="16" y1="11" y2="11" />
    </>,
  );

export const CornerUpRightIcon: React.FC<IconProps> = ({ size = 13, className, style }) =>
  base(
    size,
    className,
    style,
    <>
      <path d="m15 14 5-5-5-5" />
      <path d="M4 20v-7a4 4 0 0 1 4-4h12" />
    </>,
  );
