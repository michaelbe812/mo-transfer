import { defineConfig } from 'vitest/config';

/** Contract tests of the lint executor: in-process engine vs. the real ESLint CLI (Node). */
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['src/**/*.spec.mjs'],
    environment: 'node',
    testTimeout: 60_000,
  },
});
