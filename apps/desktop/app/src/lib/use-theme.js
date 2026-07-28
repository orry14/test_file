import { useEffect, useState } from 'react';
import { getTheme, subscribeTheme } from './theme.js';

// Recharts props are plain JS values and can't reference CSS variables, so any
// chart has to re-render to recolor. Subscribing here is what makes that happen.
export function useTheme() {
  const [theme, setTheme] = useState(getTheme);
  useEffect(() => subscribeTheme(setTheme), []);
  return theme;
}

export default useTheme;
