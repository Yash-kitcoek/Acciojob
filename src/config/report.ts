import { Env, env, envSchema } from './env';

/** What the evaluator's deployment must use. */
const REQUIRED = {
  ENABLE_EVAL_ACTORS: 'true',
  LOCATION_TTL_SECONDS: 60,
  OFFER_TTL_SECONDS: 30,
  ENABLE_BATCHING: 'false',
} satisfies Partial<Env>;

/** Only whether these are set is ever reported. */
const SECRET = ['MONGODB_URI', 'REDIS_URL', 'JWT_SECRET', 'PAYMENT_WEBHOOK_SECRET', 'SUPPORT_AI_API_KEY'];

export interface ConfigLine {
  name: string;
  state: 'SET' | 'DEFAULT' | 'MISSING' | 'MISMATCH';
  note?: string;
}

/** Every setting without the value of any secret. All are valid, or the app would not have started. */
export function configReport(raw: NodeJS.ProcessEnv, parsed: Env = env): ConfigLine[] {
  return (Object.keys(envSchema.shape) as (keyof Env)[]).map((name) => {
    const state = raw[name] ? 'SET' : 'DEFAULT';
    if (SECRET.includes(name)) {
      return raw[name] ? { name, state, note: 'secret, not shown' } : { name, state: 'MISSING' };
    }
    if (name in REQUIRED) {
      const required = REQUIRED[name as keyof typeof REQUIRED];
      if (parsed[name] !== required) return { name, state: 'MISMATCH', note: `the brief needs ${required}` };
      return { name, state, note: `${required}, as the brief needs` };
    }
    return { name, state };
  });
}
