import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base './' so the built bundle loads over file:// inside Electron.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
