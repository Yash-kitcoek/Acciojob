import { Router } from 'express';
import { orderController } from './order.controller';
import { authenticate, requireRole } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { createOrderSchema, orderIdSchema } from './order.validation';

const router = Router();

// All order routes require authentication
router.use(authenticate);

// Create order (customer only)
router.post(
  '/',
  requireRole('customer', 'admin'),
  validate(createOrderSchema),
  (req, res, next) => orderController.createOrder(req, res, next)
);

// Get my orders (customer)
router.get(
  '/my-orders',
  requireRole('customer'),
  (req, res, next) => orderController.getMyOrders(req, res, next)
);

// Get specific order
router.get(
  '/:orderId',
  validate(orderIdSchema),
  (req, res, next) => orderController.getOrder(req, res, next)
);

// Mark order ready for dispatch (restaurant only)
router.post(
  '/:orderId/ready',
  requireRole('restaurant', 'admin'),
  validate(orderIdSchema),
  (req, res, next) => orderController.markOrderReady(req, res, next)
);

// Pick up and deliver (assigned rider only)
router.post(
  '/:orderId/pickup',
  requireRole('rider', 'admin'),
  validate(orderIdSchema),
  orderController.transitionOrder('pickup')
);

router.post(
  '/:orderId/deliver',
  requireRole('rider', 'admin'),
  validate(orderIdSchema),
  orderController.transitionOrder('deliver')
);

// Cancel before pickup (owning customer only)
router.post(
  '/:orderId/cancel',
  requireRole('customer', 'admin'),
  validate(orderIdSchema),
  orderController.transitionOrder('cancel')
);

export default router;
