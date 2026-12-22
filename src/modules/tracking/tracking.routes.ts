import { Router } from 'express';
import { trackingController } from './tracking.controller';
import { authenticate } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { z } from 'zod';

const router = Router();

const orderIdSchema = z.object({
  params: z.object({
    orderId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  }),
});

router.get(
  '/:orderId',
  authenticate,
  validate(orderIdSchema),
  (req, res, next) => trackingController.getTracking(req, res, next)
);

export default router;
