import React from 'react';

export const PageLoader: React.FC = () => (
  <div className="flex items-center justify-center min-h-[60vh]">
    <div
      className="w-8 h-8 rounded-full border-2 border-white/10"
      style={{ borderTopColor: 'var(--color-primary)', animation: 'var(--animate-spinner)' }}
    />
  </div>
);

export default PageLoader;
