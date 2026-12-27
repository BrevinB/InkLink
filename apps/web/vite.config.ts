import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `wrangler dev`, see apps/server/wrangler.jsonc. Keep the Host header: the Worker rejects requests
// whose Origin doesn't match it.
const worker = { target: 'http://localhost:8787', changeOrigin: false };

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true, // expose on LAN so a phone can be the overhead cam
    proxy: {
      '/api': worker,
      '/health': worker,
      '/ws': { ...worker, ws: true },
    },
  },
  build: {
    // OpenCV.js (lazy chunk) is legitimately ~10MB; it only loads on first identify.
    chunkSizeWarningLimit: 11000,
  },
});
