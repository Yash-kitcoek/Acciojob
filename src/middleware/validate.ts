import { Request, Response, NextFunction } from 'express';
import { z, ZodSchema } from 'zod';
import { ValidationError } from '../shared/errors';

export function validate(schema: ZodSchema) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      const parsed = schema.parse({
        headers: req.headers,
        body: req.body,
        params: req.params,
        query: req.query,
      });
      // Keep only the validated fields, with defaults filled in
      if (parsed.body) req.body = parsed.body;
      next();
    } catch (error) {
      if (error instanceof z.ZodError) {
        const messages = error.errors.map((err) => `${err.path.join('.')}: ${err.message}`);
        next(new ValidationError(messages.join('; ')));
      } else {
        next(error);
      }
    }
  };
}
