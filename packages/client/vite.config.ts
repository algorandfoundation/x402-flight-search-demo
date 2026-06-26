import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Minimal Vite config: wire the React plugin (the dependency was present but
// unconfigured) and resolve the shared workspace package to its TS source so
// the dev server / build run straight against source without a prior `dist`.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@x402-flight-scaffold/shared': fileURLToPath(
        new URL('../shared/src/index.ts', import.meta.url)
      )
    }
  }
});
