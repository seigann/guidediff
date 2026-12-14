import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: path.resolve(__dirname, 'src/web'),
  plugins: [react()],
  worker: {
    format: 'es',
  },
  build: {
    outDir: path.resolve(__dirname, 'dist/web'),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    host: '127.0.0.1',
    port: 19431,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:19430',
        changeOrigin: false,
      },
    },
  },
});
