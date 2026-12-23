import { randomUUID } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { requestContext } from '../shared/logger';

/** Gives every request an id, returned in X-Request-Id and added to each log line it causes. */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const supplied = req.get('X-Request-Id');
  // Only a plain id is reused, so a caller cannot write arbitrary text into the logs
  const id = supplied && /^[\w-]{1,64}$/.test(supplied) ? supplied : randomUUID();
  res.set('X-Request-Id', id);
  requestContext.run({ requestId: id }, next);
}
