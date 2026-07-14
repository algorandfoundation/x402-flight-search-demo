import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Minimal Vite config: wire the React plugin (the dependency was present but
// unconfigured) and resolve the shared workspace package to its TS source so
// the dev server / build run straight against source without a prior `dist`.
// The agent SSE server (packages/agent) listens on AGENT_PORT (default 8788).
// Proxy /agent → that server so the browser POSTs same-origin (no CORS) and
// streams text/event-stream straight through (proxy must not buffer SSE).
const AGENT_TARGET = process.env.AGENT_PROXY_TARGET ?? 'http://localhost:8788';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@x402-flight-scaffold/shared': fileURLToPath(
        new URL('../shared/src/index.ts', import.meta.url)
      )
    }
  },
  server: {
    proxy: {
      '/agent': {
        target: AGENT_TARGET,
        changeOrigin: true
      }
    }
  }
});
