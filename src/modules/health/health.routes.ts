import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { redis } from '../../config/redis';

const router = Router();

router.get('/live', (_req: Request, res: Response) => {
  res.json({ status: 'ok' });
});

router.get('/ready', async (_req: Request, res: Response) => {
  try {
    const checks: Record<string, string> = {};
    
    // Check MongoDB
    if (mongoose.connection.readyState === 1) {
      checks.database = 'ok';
    } else {
      checks.database = 'disconnected';
    }
    
    // Check Redis
    try {
      await redis.ping();
      checks.redis = 'ok';
    } catch {
      checks.redis = 'error';
    }
    
    const allOk = Object.values(checks).every((status) => status === 'ok');
    
    res.status(allOk ? 200 : 503).json({
      status: allOk ? 'ready' : 'not_ready',
      checks,
    });
  } catch (error) {
    res.status(503).json({
      status: 'error',
      error: 'Health check failed',
    });
  }
});

export default router;
