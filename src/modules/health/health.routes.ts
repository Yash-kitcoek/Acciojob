import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { redis } from '../../config/redis';

const CHECK_TIMEOUT_MS = 2000;

const router = Router();

/** Commands wait for a lost connection to return, so without a limit this would hang, not fail. */
async function answers(check: Promise<unknown> | undefined): Promise<'ok' | 'error'> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'error'>((resolve) => {
    timer = setTimeout(() => resolve('error'), CHECK_TIMEOUT_MS);
  });
  const result = Promise.resolve(check).then(() => 'ok' as const, () => 'error' as const);
  return Promise.race([result, timeout]).finally(() => clearTimeout(timer));
}

router.get('/live', (_req: Request, res: Response) => {
  res.json({ status: 'ok' });
});

router.get('/ready', async (_req: Request, res: Response) => {
  const connected = mongoose.connection.readyState === 1;
  const [database, queue] = await Promise.all([
    connected ? answers(mongoose.connection.db?.command({ ping: 1 })) : 'error',
    answers(redis.ping()),
  ]);
  const ready = database === 'ok' && queue === 'ok';
  res
    .status(ready ? 200 : 503)
    .json({ status: ready ? 'ready' : 'not_ready', checks: { database, redis: queue } });
});

export default router;
