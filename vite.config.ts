import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // Relative assets keep the build working at the domain root and under /image-compressor/.
  base: './',
  plugins: [react()],
  // ffmpeg.wasm spawns its own worker; pre-bundling breaks its URL.
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'] },
  server: { port: 3000, host: '0.0.0.0' },
  preview: { port: 3000, host: '0.0.0.0' },
});
