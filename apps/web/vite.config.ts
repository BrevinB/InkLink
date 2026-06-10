import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true, // expose on LAN so a phone can be the overhead cam
  },
  build: {
    // OpenCV.js (lazy chunk) is legitimately ~10MB; it only loads on first identify.
    chunkSizeWarningLimit: 11000,
  },
});
