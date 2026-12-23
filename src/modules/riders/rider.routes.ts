import { NextFunction, Response, Router } from 'express';
import { riderController } from './rider.controller';
import { authenticate, AuthRequest, requireRole } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import {
  availabilitySchema,
  locationPingSchema,
  offerSchema,
  riderIdSchema,
} from './rider.validation';
import { locationLimiter } from '../../middleware/rate-limit';
import { ForbiddenError } from '../../shared/errors';

const router = Router();

/** The rider named in the path must be the caller. */
function requireSelf(req: AuthRequest, _res: Response, next: NextFunction): void {
  const { role, userId } = req.user!;
  const allowed = role === 'admin' || (role === 'rider' && userId === req.params.id);
  next(allowed ? undefined : new ForbiddenError('You can only act as yourself'));
}

// All rider routes require authentication
router.use(authenticate);

// Update rider availability
router.patch(
  '/me/availability',
  requireRole('rider'),
  validate(availabilitySchema),
  (req, res, next) => riderController.updateAvailability(req, res, next)
);

// Get rider profile
router.get(
  '/me',
  requireRole('rider'),
  (req, res, next) => riderController.getProfile(req, res, next)
);

router.post(
  '/:id/location',
  requireSelf,
  locationLimiter,
  validate(locationPingSchema),
  (req, res, next) => riderController.sendLocationPing(req, res, next)
);

router.get(
  '/:id/offers',
  requireSelf,
  validate(riderIdSchema),
  (req, res, next) => riderController.getOffers(req, res, next)
);

// Tells the rider about new offers at once; accepting still goes through the route below
router.get(
  '/:id/offers/stream',
  requireSelf,
  validate(riderIdSchema),
  (req, res, next) => riderController.streamOffers(req, res, next)
);

router.post(
  '/:id/offers/:offerId/accept',
  requireSelf,
  validate(offerSchema),
  (req, res, next) => riderController.acceptOffer(req, res, next)
);

export default router;
