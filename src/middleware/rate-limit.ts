import { createHash } from 'crypto';
import { Request } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';

const limiter = (windowMs: number, max: number, message: string, keyGenerator?: (req: Request) => string) =>
  rateLimit({
    windowMs,
    max,
    message: { error: { message, code: 'RATE_LIMITED' } },
    standardHeaders: true,
    legacyHeaders: false,
    ...(keyGenerator && { keyGenerator }),
  });

// Per token, not per address: many riders and customers can share one network
const byToken = (req: Request) =>
  req.headers.authorization
    ? createHash('sha256').update(req.headers.authorization).digest('hex')
    : req.ip!;

export const apiLimiter = limiter(
  env.RATE_LIMIT_WINDOW_MS,
  env.RATE_LIMIT_MAX_REQUESTS,
  'Too many requests, please try again later',
  byToken
);

// Each question can cost money at the AI provider
export const supportLimiter = limiter(60000, 30, 'Too many questions, please wait a minute', byToken);

export const demoLimiter = limiter(60000, 20, 'Too many demo requests, please wait a minute');

// Riders ping every 5 seconds; this leaves room for bursts after a lost connection
export const locationLimiter = limiter(
  10000,
  20,
  'Location ping rate exceeded',
  (req) => (req as { user?: { userId: string } }).user?.userId ?? req.ip!
);
