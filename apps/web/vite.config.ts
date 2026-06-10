import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    // Pre-bundle the huge OpenCV module at dev-server start; discovering it lazily mid-session
    // stalls the first identify while Vite re-optimizes (and can force a page reload).
    include: ['@techstark/opencv-js'],
  },
  server: {
    port: 5173,
    host: true, // expose on LAN so a phone can be the overhead cam
  },
  build: {
    // OpenCV.js (lazy chunk) is legitimately ~10MB; it only loads on first identify.
    chunkSizeWarningLimit: 11000,
  },
});
