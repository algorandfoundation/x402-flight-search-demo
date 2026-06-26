// Load the monorepo-ROOT .env here, at the executable entrypoint — NOT in
// config.ts (library code, kept hermetic for tests). `npm run dev -w <pkg>` runs
// with cwd = the package dir, so plain `dotenv/config` (cwd-relative) would miss
// the root .env and config would silently fall back to placeholder defaults
// (e.g. the wrong payTo). Resolve the root .env relative to THIS file, and load
// it BEFORE importing app/config so process.env is populated when config reads it.
import { config as loadEnv } from 'dotenv';
import { fileURLToPath } from 'node:url';

async function main(): Promise<void> {
  loadEnv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)) });
  const { createApp } = await import('./app.js');
  const { config } = await import('./config.js');

  createApp().listen(config.port, () => {
    console.log(`Resource server listening on http://localhost:${config.port}`);
  });
}

void main();
