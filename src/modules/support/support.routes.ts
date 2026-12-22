import { Router } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../../middleware/auth';
import { supportLimiter } from '../../middleware/rate-limit';
import { validate } from '../../middleware/validate';
import { objectId } from '../orders/order.validation';
import { supportService } from './support.service';

const askSchema = z.object({
  body: z.object({ order_id: objectId, question: z.string().trim().min(1).max(500) }),
});

const router = Router();

router.post(
  '/ask',
  authenticate,
  supportLimiter,
  validate(askSchema),
  async (req: AuthRequest, res, next) => {
    try {
      res.json(await supportService.ask(req.user!, req.body.order_id, req.body.question));
    } catch (error) {
      next(error);
    }
  }
);

export default router;
