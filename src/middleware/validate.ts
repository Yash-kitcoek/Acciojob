import { Request, Response, NextFunction } from 'express';
import { z, ZodType } from 'zod';
import { ValidationError } from '../shared/errors';

export function validate(schema: ZodType) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      const { body } = schema.parse({
        headers: req.headers,
        body: req.body,
        params: req.params,
        query: req.query,
      }) as { body?: unknown };
      // Keep only the validated fields, with defaults filled in
      if (body) req.body = body;
      next();
    } catch (error) {
      if (error instanceof z.ZodError) {
        const messages = error.issues.map((err) => `${err.path.join('.')}: ${err.message}`);
        next(new ValidationError(messages.join('; ')));
      } else {
        next(error);
      }
    }
  };
}
