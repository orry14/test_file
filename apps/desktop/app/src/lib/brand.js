import { useTheme } from './use-theme.js';
import darkMark from '../assets/landing/appicon.png';
import lightMark from '../assets/landing/appicon-light.png';

// The mark ships on its own background, so the wrong one puts a navy tile on a
// white page (or the reverse). Pick by theme rather than by page.
export function useAppIcon() {
  return useTheme() === 'light' ? lightMark : darkMark;
}
