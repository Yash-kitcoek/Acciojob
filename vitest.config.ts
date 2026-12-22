import path from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      // Vite 5 cannot resolve this wildcard export of the SDK; Node can
      '@anthropic-ai/sdk/helpers/beta/json-schema': path.resolve(
        'node_modules/@anthropic-ai/sdk/helpers/beta/json-schema.mjs'
      ),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/isolate.ts', './tests/setup.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
    // Each worker has its own database (tests/isolate.ts); four is safe for local MongoDB
    maxWorkers: 4,
    minWorkers: 1,
    env: {
      NODE_ENV: 'test',
      JWT_SECRET: 'test-only-secret-that-is-at-least-32-chars',
      JWT_ISSUER: 'tomato-live',
      JWT_AUDIENCE: 'tomato-live-clients',
      LOCATION_TTL_SECONDS: '60',
      OFFER_TTL_SECONDS: '30',
      DISPATCH_RETRY_BACKOFF_MS: '50',
      RATE_LIMIT_MAX_REQUESTS: '1000',
      PAYMENT_WEBHOOK_SECRET: 'test-only-webhook-secret',
      ENABLE_EVAL_ACTORS: 'true',
      ANTHROPIC_API_KEY: '', // tests never call the real API, even if .env has a key
      DEMO_MODE: 'true',
      LOG_LEVEL: 'error',
    },
  },
});
