import { useEffect, useState } from 'react';
import { getTheme, subscribeTheme, type Theme } from '@services/theme';

/**
 * Subscribe a component to the active theme. Canvas charts (chart.js) can't read
 * CSS variables reactively, so anything that needs to recolor on toggle calls
 * this to re-render when the theme flips.
 */
export const useTheme = (): Theme => {
  const [theme, setThemeState] = useState<Theme>(getTheme);
  useEffect(() => subscribeTheme(setThemeState), []);
  return theme;
};

export default useTheme;
