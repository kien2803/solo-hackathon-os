import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // The longest chain tests (dreamer/evaluate e2e) exceed the 5s default
    // only under full-suite parallel load — CPU contention, not logic.
    testTimeout: 15_000,
  },
});
