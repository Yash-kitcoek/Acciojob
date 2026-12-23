import { AsyncLocalStorage } from 'async_hooks';
import winston from 'winston';
import { env } from '../config/env';

/** Holds the id of the request being handled, however deep the code that logs is. */
export const requestContext = new AsyncLocalStorage<{ requestId: string }>();

const addRequestId = winston.format((info) => Object.assign(info, requestContext.getStore()));

export const logger = winston.createLogger({
  level: env.LOG_LEVEL,
  format: winston.format.combine(
    addRequestId(),
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ level, message, timestamp, ...meta }) => {
          const metaStr = Object.keys(meta).length ? JSON.stringify(meta, null, 2) : '';
          return `${timestamp} [${level}]: ${message} ${metaStr}`;
        })
      ),
    }),
  ],
});
