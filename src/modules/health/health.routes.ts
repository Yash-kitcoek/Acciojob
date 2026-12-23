import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { hasTransactions } from '../../config/database';
import { env } from '../../config/env';
import { redis } from '../../config/redis';
import { within } from '../../shared/within';

const CHECK_TIMEOUT_MS = 2000;

const router = Router();

router.get('/live', (_req: Request, res: Response) => {
  res.json({ status: 'ok', commit: env.RENDER_GIT_COMMIT });
});

/** Indexes are not checked here: a process that could not create them never starts listening. */
router.get('/ready', async (_req: Request, res: Response) => {
  const connected = mongoose.connection.readyState === 1;
  const [database, queue] = await Promise.all([
    connected && within(CHECK_TIMEOUT_MS, hasTransactions(), false),
    within(CHECK_TIMEOUT_MS, redis.ping().then(() => true), false),
  ]);
  const ready = database && queue;
  const word = (ok: boolean) => (ok ? 'ok' : 'error');
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'not_ready',
    checks: { database: word(database), redis: word(queue) },
  });
});

export default router;
