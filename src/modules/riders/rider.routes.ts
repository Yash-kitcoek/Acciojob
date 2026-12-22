import { Router } from 'express';
import { riderController } from './rider.controller';
import { authenticate, requireRole } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { locationPingSchema, availabilitySchema } from './rider.validation';
import { locationLimiter } from '../../middleware/rate-limit';

const router = Router();

// All rider routes require authentication
router.use(authenticate);

// Update rider availability
router.patch(
  '/me/availability',
  requireRole('rider', 'admin'),
  validate(availabilitySchema),
  (req, res, next) => riderController.updateAvailability(req, res, next)
);

// Send location ping (rate limited)
router.post(
  '/me/location',
  requireRole('rider', 'admin'),
  locationLimiter,
  validate(locationPingSchema),
  (req, res, next) => riderController.sendLocationPing(req, res, next)
);

// Get rider profile
router.get(
  '/me',
  requireRole('rider', 'admin'),
  (req, res, next) => riderController.getProfile(req, res, next)
);

export default router;
