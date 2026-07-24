import React from 'react';

/** Full-viewport suspense fallback while lazy pages load. */
export const PageLoader: React.FC = () => (
  <div className="grid min-h-screen place-items-center bg-background">
    <div
      className="h-8 w-8 animate-spin rounded-full border-2 border-white/15 border-t-primary"
      role="status"
      aria-label="Loading"
    />
  </div>
);

export default PageLoader;
