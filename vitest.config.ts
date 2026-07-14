import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Resolve workspace packages to their TypeScript source. Without these aliases,
// imports of `@x402-flight-scaffold/*` would follow `main` -> `dist/index.js`,
// which is not built in this scaffold. Mapping to `src/index.ts` lets tests run
// straight against source.
const resolveSrc = (pkg: string) =>
  fileURLToPath(new URL(`./packages/${pkg}/src/index.ts`, import.meta.url));

export default defineConfig({
  // Components use the automatic JSX runtime (no `import React`). Force esbuild
  // to emit the automatic runtime so `.tsx` render tests don't throw
  // "React is not defined" via the classic fallback.
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: {
      '@x402-flight-scaffold/shared': resolveSrc('shared'),
      '@x402-flight-scaffold/agent': resolveSrc('agent'),
      '@x402-flight-scaffold/generator': fileURLToPath(
        new URL('./packages/server/src/generator/index.ts', import.meta.url)
      ),
      '@x402-flight-scaffold/server': fileURLToPath(
        new URL('./packages/server/src/app.ts', import.meta.url)
      ),
      '@x402-flight-scaffold/client': resolveSrc('client')
    }
  },
  test: {
    setupFiles: ['tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}', 'packages/**/*.test.{ts,tsx}']
  }
});
