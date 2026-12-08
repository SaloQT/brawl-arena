import { defineConfig } from 'vite';

// The room server (`server/**`, owned by `net`) is proxied in dev so the browser can reach it
// on the same origin: ws://<vite-host>/room. Override with BRAWL_SERVER=http://host:port.
const serverTarget = process.env.BRAWL_SERVER || 'http://localhost:8787';

export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/room': { target: serverTarget, ws: true, changeOrigin: true },
      '/ip': { target: serverTarget, changeOrigin: true },
      '/tunnel': { target: serverTarget, changeOrigin: true },
      '/health': { target: serverTarget, changeOrigin: true },
    },
  },
  preview: { host: '127.0.0.1', port: 4173 },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    // three + the addon passes are one large chunk by design; the warning is noise.
    chunkSizeWarningLimit: 1400,
  },
  optimizeDeps: { include: ['three'] },
});
