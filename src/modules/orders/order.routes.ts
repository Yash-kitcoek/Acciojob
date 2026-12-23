import { Router } from 'express';
import { orderController } from './order.controller';
import { trackingController } from '../tracking/tracking.controller';
import { authenticate, requireRole } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { createOrderSchema, orderIdSchema, updateStatusSchema } from './order.validation';

const router = Router();

// All order routes require authentication
router.use(authenticate);

router.post(
  '/',
  requireRole('customer'),
  validate(createOrderSchema),
  (req, res, next) => orderController.createOrder(req, res, next)
);

router.get(
  '/my-orders',
  requireRole('customer'),
  (req, res, next) => orderController.getMyOrders(req, res, next)
);

router.get(
  '/:id',
  validate(orderIdSchema),
  (req, res, next) => orderController.getOrder(req, res, next)
);

router.get(
  '/:id/track',
  validate(orderIdSchema),
  (req, res, next) => trackingController.trackOrder(req, res, next)
);

// Why each rider was offered the order or passed over
router.get(
  '/:id/dispatch',
  requireRole('restaurant', 'admin'),
  validate(orderIdSchema),
  (req, res, next) => orderController.getDispatch(req, res, next)
);

router.post(
  '/:id/dispatch',
  requireRole('restaurant', 'admin'),
  validate(orderIdSchema),
  (req, res, next) => orderController.searchAgain(req, res, next)
);

// Who may make which change is decided in order.service.ts
router.post(
  '/:id/status',
  validate(updateStatusSchema),
  (req, res, next) => orderController.updateStatus(req, res, next)
);

export default router;
