import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      // E3-T16 DoD: the voting module stays at or above 80 % (statements, branches, functions, lines).
      include: ['src/modules/voting/**/*.ts'],
      exclude: ['src/modules/voting/**/*.test.ts'],
      reporter: ['text-summary', 'text'],
      thresholds: { statements: 80, branches: 80, functions: 80, lines: 80 },
    },
    // Deterministic env for tests; no .env file needed in CI.
    env: {
      NODE_ENV: 'test',
      PORT: '4000',
      DATABASE_URL: 'postgresql://swipeat:swipeat@localhost:5432/swipeat_test',
      FRONTEND_URL: 'http://localhost:5173',
      GRACE_PERIOD_SECONDS: '60',
    },
  },
});
