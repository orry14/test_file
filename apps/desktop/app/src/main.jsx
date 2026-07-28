import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { initTheme } from './lib/theme.js';
import './index.css';

// Before the first paint, or the window flashes dark on the way to light.
initTheme();

// Fold renderer crashes into the main-process log file so a stuck/blank screen
// leaves a trace we can read from Settings → Open logs (see logger.cjs).
const forward = (level, text) => { try { window.tokenAPI?.logClient?.(level, text); } catch { /* ignore */ } };
window.addEventListener('error', (e) => {
  forward('error', `window.onerror: ${e?.message || e} @ ${e?.filename || ''}:${e?.lineno || ''}`);
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e?.reason;
  forward('error', `unhandledrejection: ${r?.stack || r?.message || String(r)}`);
});

createRoot(document.getElementById('root')).render(<App />);
