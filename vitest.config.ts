import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // the web app's pages import the shared renderer as the browser sees it (/render/…); test/routes.test.ts loads them
  resolve: { alias: [{ find: /^\/render\//, replacement: `${path.resolve('web/render')}/` }] },
  test: {
    // Hermetic: no real .env, no provider keys, no requests to real hosts
    setupFiles: ['test/setup.ts'],
  },
});
