import { defineConfig, type UserConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import { twinApiPlugin } from './server/twinPlugin';

export default defineConfig((): UserConfig => {
  return {
    plugins: [react(), tailwindcss(), twinApiPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
        '@components': path.resolve(__dirname, './src/components'),
        '@hooks': path.resolve(__dirname, './src/hooks'),
        '@store': path.resolve(__dirname, './src/store'),
        '@services': path.resolve(__dirname, './src/services'),
        '@appTypes': path.resolve(__dirname, './src/types'),
        '@utils': path.resolve(__dirname, './src/utils'),
        '@pages': path.resolve(__dirname, './src/pages'),
        '@api': path.resolve(__dirname, './src/api'),
        '@contexts': path.resolve(__dirname, './src/contexts'),
        '@router': path.resolve(__dirname, './src/router'),
      },
    },
    server: {
      port: 5178,
      fs: { allow: ['..'] },
    },
    preview: { port: 5178 },
  };
});
