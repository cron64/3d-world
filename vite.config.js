import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // rutas relativas: funciona en cualquier subcarpeta del servidor (p. ej. /experiments/island-world/)
  build: { target: 'esnext' },
  optimizeDeps: { esbuildOptions: { target: 'esnext' } },
  server: { port: 5173 },
});
