import { randomUUID } from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { signToken } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { latLng } from '../orders/order.validation';
import { Restaurant } from '../restaurants/restaurant.model';
import { Rider } from '../riders/rider.model';

const seedSchema = z.object({
  body: z.object({
    riders: z.number().int().min(0).max(1000),
    restaurants: z.number().int().min(0).max(100),
    customers: z.number().int().min(0).max(1000),
    near: latLng,
    rider_capacity: z.number().int().min(1).max(100).default(2),
  }),
});

const router = Router();

/** Test hook for evaluators. Mounted only when ENABLE_EVAL_ACTORS=true; never creates admins. */
router.post('/actors', validate(seedSchema), async (req, res, next) => {
  try {
    const { riders, restaurants, customers, near, rider_capacity: capacity } = req.body;
    // Up to about 1 km away in each direction, inside the dispatch radius
    const nearby = () => ({
      type: 'Point',
      coordinates: [near.lng, near.lat].map((v: number) => v + (Math.random() - 0.5) * 0.018),
    });
    const times = <T>(count: number, make: (i: number) => T) =>
      Array.from({ length: count }, (_, i) => make(i));
    
    const [riderDocs, restaurantDocs] = await Promise.all([
      Rider.insertMany(
        times(riders, (i) => ({
          name: `Eval rider ${i + 1}`,
          phoneNumber: `eval-${randomUUID()}`,
          passwordHash: 'eval-no-login',
          isOnline: true,
          location: nearby(),
          lastPingAt: new Date(),
          totalCapacityUnits: capacity,
          availableCapacityUnits: capacity,
        }))
      ),
      Restaurant.insertMany(
        times(restaurants, (i) => ({ name: `Eval restaurant ${i + 1}`, location: nearby() }))
      ),
    ]);
    
    res.status(201).json({
      riders: riderDocs.map(({ id }) => ({ id, token: signToken('rider', id), capacity })),
      restaurants: restaurantDocs.map(({ id }) => ({ id, token: signToken('restaurant', id) })),
      customers: times(customers, () => {
        const id = randomUUID();
        return { id, token: signToken('customer', id) };
      }),
    });
  } catch (error) {
    next(error);
  }
});

export default router;
