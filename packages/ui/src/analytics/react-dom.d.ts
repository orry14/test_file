// The package compiles without react-dom installed; both host apps provide it
// at runtime alongside the react peer. Only createPortal is used.
declare module 'react-dom' {
  import type { ReactNode, ReactPortal } from 'react';
  export function createPortal(
    children: ReactNode,
    container: Element | DocumentFragment,
    key?: string,
  ): ReactPortal;
}
