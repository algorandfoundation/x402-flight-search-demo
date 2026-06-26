// Load `.env` here, at the executable entrypoint — NOT in config.ts (library
// code). Must precede the app/config imports so process.env is populated before
// config reads it. Tests import createApp directly and stay hermetic.
import 'dotenv/config';
import { createApp } from './app.js';
import { config } from './config.js';

const app = createApp();

app.listen(config.port, () => {
  console.log(`Resource server listening on http://localhost:${config.port}`);
});
