// ─── App config ──────────────────────────────────────────
interface AppConfig {
  /** Base path for the twin backend (Vite server plugin). */
  twinApiUrl: string;
  title: string;
}

export const config: AppConfig = {
  twinApiUrl: '/api/twin',
  title: 'The Rope Team',
};

export default config;
