import React from 'react';
import { Loader2 } from 'lucide-react';

/**
 * In-page loading state — spinner + label, for content areas that load
 * async data below a page header that's already rendered (unlike
 * `PageLoader`, which takes over the full viewport for route-level/auth
 * loading, before any layout exists to render into).
 */
export const LoadingState: React.FC<{ label: string }> = ({ label }) => (
  <div className="flex flex-col items-center gap-3 py-24" role="status" aria-label={label}>
    <Loader2 className="animate-spin text-primary-light" size={28} />
    <p className="n-p2 text-text-secondary">{label}</p>
  </div>
);

export default LoadingState;
