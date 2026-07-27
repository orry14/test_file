import React from 'react';
import { NavLink } from 'react-router-dom';
import { Sparkles } from 'lucide-react';

interface TopNavProps {
  onAskTwin: () => void;
}

const LINKS = [
  { to: '/', label: 'Manager view', end: true },
  { to: '/me', label: 'My dashboard', end: false },
];

export const TopNav: React.FC<TopNavProps> = ({ onAskTwin }) => (
  <header className="flex items-center justify-between gap-4 mb-8 flex-wrap">
    <div className="flex items-center gap-3">
      <span className="w-8 h-3.5 rounded-full" style={{ background: 'var(--color-primary)' }} />
      <h1 className="h-title" style={{ fontSize: 26 }}>
        The Rope <span className="gradient-word">Team</span>
      </h1>
    </div>

    <div className="flex items-center gap-3">
      <nav className="top-nav flex">
        {LINKS.map((l) => (
          <NavLink
            key={l.to}
            to={l.to}
            end={l.end}
            className={({ isActive }) => `top-nav__item ${isActive ? 'top-nav__item--active' : ''}`}
          >
            {l.label}
          </NavLink>
        ))}
      </nav>
      <button className="n-btn n-btn-accent n-btn-text gap-2" onClick={onAskTwin}>
        <Sparkles size={15} /> Ask the twin
      </button>
    </div>
  </header>
);

export default TopNav;
