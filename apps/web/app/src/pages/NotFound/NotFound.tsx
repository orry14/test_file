import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Compass } from 'lucide-react';

/** 404 fallback — the design's stub pattern: a centered muted card. */
export const NotFound: React.FC = () => {
  const navigate = useNavigate();

  return (
    <div className="grid min-h-[60vh] place-items-center">
      <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] px-8 py-12 text-center">
        <Compass size={26} className="text-text-muted" aria-hidden />
        <p className="eyebrow">404</p>
        <h1 className="h-title text-text-primary">We couldn’t find that page.</h1>
        <p className="n-p3 text-text-secondary">
          Same shell, same palette — this address just doesn’t lead anywhere.
        </p>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="n-btn n-btn-primary n-btn-text mt-3"
        >
          Go home
        </button>
      </div>
    </div>
  );
};

export default NotFound;
