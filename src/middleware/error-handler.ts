import { Request, Response, NextFunction } from 'express';
import { AppError } from '../shared/errors';
import { logger } from '../shared/logger';
import { env } from '../config/env';

export function errorHandler(
  error: Error,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({
      error: {
        message: error.message,
        code: error.code,
      },
    });
    return;
  }
  
  // Errors from the body parser, such as invalid JSON, carry their own 4xx status
  const status = (error as { status?: number }).status;
  if (status && status >= 400 && status < 500) {
    res.status(status).json({ error: { message: error.message, code: 'BAD_REQUEST' } });
    return;
  }
  
  // Log unexpected errors
  logger.error('Unexpected error:', {
    error: error.message,
    stack: error.stack,
    path: req.path,
    method: req.method,
  });
  
  // Don't leak internal errors in production
  const message = env.NODE_ENV === 'development' ? error.message : 'Internal server error';
  
  res.status(500).json({
    error: {
      message,
      code: 'INTERNAL_ERROR',
    },
  });
}
