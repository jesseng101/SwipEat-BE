import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts', 'scripts/**/*.test.ts'],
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
