import React from 'react';
import { useTheme } from '@hooks/useTheme';

/**
 * The app icon. It ships on its own background rather than transparent, so the
 * wrong variant puts a navy tile on a white page — pick by theme, not by page.
 */
export const BrandMark: React.FC<React.ImgHTMLAttributes<HTMLImageElement>> = (props) => {
  const theme = useTheme();
  return <img {...props} src={theme === 'light' ? '/appicon-light.png' : '/appicon.png'} />;
};
