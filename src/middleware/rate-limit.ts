import rateLimit from 'express-rate-limit';
import { env } from '../config/env';

export const apiLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: env.RATE_LIMIT_MAX_REQUESTS,
  message: 'Too many requests from this IP, please try again later',
  standardHeaders: true,
  legacyHeaders: false,
});

export const demoLimiter = rateLimit({
  windowMs: 60000,
  max: 20,
  message: 'Too many demo requests, please wait a minute',
  standardHeaders: true,
  legacyHeaders: false,
});

export const locationLimiter = rateLimit({
  windowMs: 10000, // 10 seconds
  max: 5, // 5 pings per 10 seconds (allowing 1 every 2 seconds)
  message: 'Location ping rate exceeded',
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    // Rate limit per rider
    return (req as any).user?.userId || req.ip;
  },
});
