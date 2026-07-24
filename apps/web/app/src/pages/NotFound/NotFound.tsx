import React from 'react';
import { useNavigate } from 'react-router-dom';

/** 404 fallback — mirrors connect's NotFound page. */
export const NotFound: React.FC = () => {
  const navigate = useNavigate();

  return (
    <div className="grid min-h-[60vh] place-items-center text-center">
      <div>
        <h1 className="text-6xl font-bold text-text-primary">404</h1>
        <p className="n-p2 mt-3 text-text-secondary">We couldn’t find that page.</p>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="n-btn n-btn-primary n-btn-text mx-auto mt-6"
        >
          Go home
        </button>
      </div>
    </div>
  );
};

export default NotFound;
