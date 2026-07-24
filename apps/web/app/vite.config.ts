import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import path from 'path';

// Mirrors the connect-ui alias map so imports read identically across projects.
export default defineConfig(({ isPreview }) => ({
  // basic-ssl serves the DEV server over HTTPS with a self-signed cert (same as
  // connect / learn). The browser shows a one-time "not secure" warning — accept
  // it to proceed. It's scoped OUT of `vite preview` (the `npm run start` the
  // Docker image runs) so the pod serves plain HTTP on :3000 — the K8s Service
  // and ingress terminate TLS, and a self-signed cert on the backend would break
  // routing and health checks.
  plugins: [react(), tailwindcss(), ...(isPreview ? [] : [basicSsl()])],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@components': path.resolve(__dirname, './src/components'),
      '@hooks': path.resolve(__dirname, './src/hooks'),
      '@store': path.resolve(__dirname, './src/store'),
      '@services': path.resolve(__dirname, './src/services'),
      '@appTypes': path.resolve(__dirname, './src/types'),
      '@pages': path.resolve(__dirname, './src/pages'),
      '@data': path.resolve(__dirname, './src/data'),
      '@router': path.resolve(__dirname, './src/router'),
      '@assets': path.resolve(__dirname, './src/assets'),
    },
  },
  server: {
    port: 5175,
    // HTTPS (self-signed, via basic-ssl) for the DEV server only. Vite's preview
    // server inherits `server.https` when `preview.https` is unset, so we must
    // omit it under preview — otherwise the container would serve HTTPS with no
    // cert on :3000 and the ingress/health checks would fail.
    ...(isPreview ? {} : { https: {} }),
    // Local dev: with VITE_API_BASE_URL unset, config.ts returns '' for
    // localhost, so API calls go same-origin to /api and this proxy forwards
    // them to the locally-running ropeteam-api on :3000. (The API is plain HTTP
    // — Vite proxies to it server-side, so the browser only ever talks HTTPS to
    // Vite.) Vite resolves `preview.proxy` to `server.proxy` when the preview
    // block omits it, so `vite preview` gets the same forwarding for free —
    // which is why config.ts can treat localhost as "proxy exists" in both dev
    // and preview. Setting VITE_API_BASE_URL locally bypasses this entirely and
    // points the browser straight at a deployed API.
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
  // Production preview (`npm run start` → `vite preview`) — a local/containerised
  // way to serve the real build. Vercel does NOT run this: it serves `dist/`
  // from its own CDN, so nothing here affects the hosted deploy (see
  // vercel.json for the rewrite and headers that do). `host: true` binds to
  // 0.0.0.0 so the server is reachable from outside a container; `strictPort`
  // fails loudly if 3000 is taken rather than silently slipping to a port
  // nothing is routed to.
  //
  // `allowedHosts` is Vite's DNS-rebinding protection: requests whose Host
  // header isn't on the allowlist are rejected. Leading-dot entries match the
  // apex and every subdomain under it. The old Napster apexes are gone with the
  // spin-out — a preview server fronted by one of them would now be rejected,
  // which is the correct answer.
  preview: {
    port: 3000,
    host: true,
    strictPort: true,
    allowedHosts: ['localhost', '.ropeteam.ai'],
  },
}));
