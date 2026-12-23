import { NextFunction, Response, Router } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { ForbiddenError } from '../../shared/errors';
import { getMetrics } from '../ops/ops.service';
import { objectId } from '../orders/order.validation';
import { demoService } from './demo.service';

const router = Router();

router.post('/session', async (_req, res, next) => {
  try {
    res.status(201).json(await demoService.createSession());
  } catch (error) {
    next(error);
  }
});

function requireDemoCustomer(req: AuthRequest, _res: Response, next: NextFunction): void {
  const { role, userId } = req.user!;
  const allowed = role === 'customer' && /^demo-\d+-/.test(userId);
  next(allowed ? undefined : new ForbiddenError('Only demo customers can do this'));
}

router.post(
  '/payment',
  authenticate,
  requireDemoCustomer,
  validate(z.object({ body: z.object({ order_id: objectId }) })),
  async (req: AuthRequest, res, next) => {
    try {
      res.json(await demoService.createPayment(req.user!.userId, req.body.order_id));
    } catch (error) {
      next(error);
    }
  }
);

/** Totals only, so the demo's operations page needs no admin token. */
router.get('/metrics', async (_req, res, next) => {
  try {
    res.json(await getMetrics());
  } catch (error) {
    next(error);
  }
});

router.post('/race', authenticate, requireDemoCustomer, async (req: AuthRequest, res, next) => {
  try {
    res.json(await demoService.runRace(req.user!.userId));
  } catch (error) {
    next(error);
  }
});

export default router;
