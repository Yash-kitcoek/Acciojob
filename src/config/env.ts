import { config } from 'dotenv';
import { z } from 'zod';

config();

// A setting such as OFFER_TTL_SECONDS=0 or -5 would break dispatch silently, so the app does not start
const positive = z.coerce.number().int().positive();
const zeroOrMore = z.coerce.number().int().min(0);

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: positive.max(65535).default(4000),
  MONGODB_URI: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z
    .string()
    .min(32)
    .refine((s) => !s.startsWith('replace-with'), 'still has the example value'),
  JWT_ISSUER: z.string().default('tomato-live'),
  JWT_AUDIENCE: z.string().default('tomato-live-clients'),
  JWT_EXPIRES_IN: z.string().default('24h'),
  PAYMENT_WEBHOOK_SECRET: z.string().min(16),
  PAYMENT_WEBHOOK_TOLERANCE_SECONDS: positive.default(300),
  LOCATION_TTL_SECONDS: positive.default(60),
  LOCATION_MAX_CLOCK_SKEW_SECONDS: zeroOrMore.default(30),
  DISPATCH_INITIAL_RADIUS_METERS: positive.default(3000),
  DISPATCH_MAX_RADIUS_METERS: positive.default(10000),
  DISPATCH_MAX_CANDIDATES: positive.default(30),
  DISPATCH_GIVE_UP_MINUTES: positive.default(60),
  DISPATCH_ABANDON_HOURS: positive.default(24),
  OFFER_TTL_SECONDS: positive.default(30),
  DISPATCH_RETRY_ATTEMPTS: positive.default(5),
  DISPATCH_RETRY_BACKOFF_MS: positive.default(1000),
  ETA_ASSUMED_SPEED_KMPH: z.coerce.number().positive().default(20),
  ETA_BUFFER_MINUTES: zeroOrMore.default(3),
  ETA_MIN_MINUTES: zeroOrMore.default(5),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  RENDER_GIT_COMMIT: z.string().optional(), // set by Render
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
  WORKER_CONCURRENCY: positive.default(5),
  RATE_LIMIT_WINDOW_MS: positive.default(60000),
  SUPPORT_AI_API_KEY: z.string().trim().optional(),
  SUPPORT_AI_BASE_URL: z
    .string()
    .url()
    .default('https://generativelanguage.googleapis.com/v1beta/openai'),
  SUPPORT_AI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  SUPPORT_AI_DAILY_LIMIT: zeroOrMore.default(200),
  SUPPORT_AI_TIMEOUT_SECONDS: positive.default(25),
  PREPARATION_THRESHOLD_MINUTES: positive.default(20),
  ENABLE_BATCHING: z.enum(['true', 'false']).default('false'),
  ENABLE_EVAL_ACTORS: z.enum(['true', 'false']).default('false'),
  DEMO_MODE: z.enum(['true', 'false']).default('false'),
  RATE_LIMIT_AUTH_FAILURES: positive.default(300),
  RATE_LIMIT_WEBHOOK_FAILURES: positive.default(300),
  RATE_LIMIT_EVALUATION: positive.default(60),
  RATE_LIMIT_SUPPORT: positive.max(65535).default(30),
  RATE_LIMIT_LOCATION: positive.default(120),
  RATE_LIMIT_MAX_REQUESTS: positive.default(1200),
}).refine((e) => e.DISPATCH_MAX_RADIUS_METERS >= e.DISPATCH_INITIAL_RADIUS_METERS, {
  path: ['DISPATCH_MAX_RADIUS_METERS'],
  message: 'must not be smaller than DISPATCH_INITIAL_RADIUS_METERS',
});

export type Env = z.infer<typeof envSchema>;

let env: Env;

try {
  env = envSchema.parse(process.env);
} catch (error) {
  if (error instanceof z.ZodError) {
    console.error('❌ Invalid environment variables:');
    error.issues.forEach((err) => console.error(`  - ${err.path.join('.')}: ${err.message}`));
    process.exit(1);
  }
  throw error;
}

export { env };
