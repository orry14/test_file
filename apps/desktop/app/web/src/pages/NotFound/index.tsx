import React from 'react';
import { Link } from 'react-router-dom';

export const NotFound: React.FC = () => (
  <div className="flex items-center justify-center min-h-[60vh]">
    <div className="n-card text-center p-10">
      <h2 className="h-title mb-2">Off the rope</h2>
      <p className="n-p3 text-text-muted mb-5">That route doesn't exist.</p>
      <Link to="/" className="n-btn n-btn-accent n-btn-text inline-flex">
        Back to the feed
      </Link>
    </div>
  </div>
);

export default NotFound;
