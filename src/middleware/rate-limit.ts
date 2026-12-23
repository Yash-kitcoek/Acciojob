import { createHash } from 'crypto';
import { Request } from 'express';
import rateLimit, { Options } from 'express-rate-limit';
import { env } from '../config/env';
import { AuthRequest } from './auth';

const MINUTE = 60000;

function limiter(max: () => number, message: string, options: Partial<Options> = {}) {
  return rateLimit({
    windowMs: MINUTE,
    limit: max,
    message: { error: { message, code: 'RATE_LIMITED' } },
    standardHeaders: true, // RateLimit-* headers, plus Retry-After on 429
    legacyHeaders: false,
    ...options,
  });
}

// Per token, not per address: many riders and customers can share one network
const byToken = (req: Request) =>
  req.headers.authorization
    ? createHash('sha256').update(req.headers.authorization).digest('hex')
    : req.ip!;

// For limits placed after login: a second token for the same user does not raise the limit
const byUser = (req: AuthRequest) => req.user!.userId;

export const apiLimiter = limiter(
  () => env.RATE_LIMIT_MAX_REQUESTS,
  'Too many requests, please try again later',
  { windowMs: env.RATE_LIMIT_WINDOW_MS, keyGenerator: byToken }
);

/** Slows down guessing tokens. Counts only requests refused with 401, per address. */
export const authFailureLimiter = limiter(
  () => env.RATE_LIMIT_AUTH_FAILURES,
  'Too many failed logins, please try again later',
  { skipSuccessfulRequests: true, requestWasSuccessful: (_req, res) => res.statusCode !== 401 }
);

/** Valid payments are never limited: only refused webhooks count, per address. */
export const webhookLimiter = limiter(
  () => env.RATE_LIMIT_WEBHOOK_FAILURES,
  'Too many refused webhooks, please try again later',
  { skipSuccessfulRequests: true }
);

export const evaluationLimiter = limiter(
  () => env.RATE_LIMIT_EVALUATION,
  'Too many seeding requests, please wait a minute'
);

// Each question can cost money at the AI provider
export const supportLimiter = limiter(
  () => env.RATE_LIMIT_SUPPORT,
  'Too many questions, please wait a minute',
  { keyGenerator: byUser }
);

export const demoLimiter = limiter(() => 20, 'Too many demo requests, please wait a minute');

// Riders ping every 5 seconds, 12 a minute; the rest is room for bursts after a lost connection
export const locationLimiter = limiter(
  () => env.RATE_LIMIT_LOCATION,
  'Location ping rate exceeded',
  { keyGenerator: byUser }
);
