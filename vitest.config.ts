import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
    // Test files share one database, which each file drops when it finishes
    fileParallelism: false,
    // Set here so tests never touch the database or queue configured in .env
    env: {
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://localhost:27017/tomato_live_test?replicaSet=rs0',
      REDIS_URL: 'redis://localhost:6379/1',
      JWT_SECRET: 'test-only-secret-that-is-at-least-32-chars',
      JWT_ISSUER: 'tomato-live',
      JWT_AUDIENCE: 'tomato-live-clients',
      DISPATCH_RETRY_BACKOFF_MS: '50',
      RATE_LIMIT_MAX_REQUESTS: '1000',
      LOG_LEVEL: 'error',
    },
  },
});
