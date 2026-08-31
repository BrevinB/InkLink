import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  if (command === 'build' && !env.VITE_SERVER_URL?.trim()) {
    throw new Error('VITE_SERVER_URL is required for production builds');
  }

  return {
    plugins: [react()],
    server: {
      port: 5173,
      host: true, // expose on LAN so a phone can be the overhead cam
    },
    build: {
      // OpenCV.js (lazy chunk) is legitimately ~10MB; it only loads on first identify.
      chunkSizeWarningLimit: 11000,
    },
  };
});
