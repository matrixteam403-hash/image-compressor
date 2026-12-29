import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // Relative assets keep the build working at the domain root and under /image-compressor/.
  base: './',
  plugins: [react()],
  // ffmpeg.wasm spawns its own worker; pre-bundling breaks its URL.
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'] },
  build: {
    rollupOptions: {
      output: {
        // Split heavy vendor code so the app shell loads and caches separately.
        manualChunks(id: string) {
          if (id.includes('node_modules/mediabunny')) return 'mediabunny';
          if (id.includes('node_modules/react')) return 'react-vendor';
        },
      },
    },
  },
  server: { port: 3000, host: '0.0.0.0' },
  preview: { port: 3000, host: '0.0.0.0' },
});
