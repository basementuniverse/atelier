import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Hermetic: no real .env, no provider keys, no requests to real hosts
    setupFiles: ['test/setup.ts'],
  },
});
