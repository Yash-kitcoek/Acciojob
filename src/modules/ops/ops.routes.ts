import { Router } from 'express';
import { authenticate, requireRole } from '../../middleware/auth';
import { getMetrics } from './ops.service';

const router = Router();

router.get('/metrics', authenticate, requireRole('admin'), async (_req, res, next) => {
  try {
    res.json(await getMetrics());
  } catch (error) {
    next(error);
  }
});

export default router;
