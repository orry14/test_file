import React from 'react';
import { Sun, Moon } from 'lucide-react';
import { setTheme } from '@services/theme';
import { useTheme } from '@hooks/useTheme';

/** Light/dark switch — mirrors the TopBar icon-button style. */
export const ThemeToggle: React.FC = () => {
  const theme = useTheme();

  const toggle = () => setTheme(theme === 'dark' ? 'light' : 'dark');

  const isDark = theme === 'dark';
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={isDark ? 'Light mode' : 'Dark mode'}
      className="grid h-9 w-9 place-items-center rounded-full border border-white/10 bg-white/5 text-text-secondary transition-colors hover:bg-white/10 hover:text-text-primary"
    >
      {isDark ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  );
};

export default ThemeToggle;
