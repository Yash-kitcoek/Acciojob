import { env } from '../../config/env';
import { logger } from '../../shared/logger';
import { DispatchStatus, OrderStatus } from '../../shared/types';
import { Order } from '../orders/order.model';
import { Rider } from '../riders/rider.model';
import { dispatchJobId, dispatchQueue } from './queue';

const EARTH_RADIUS_METERS = 6378100;
const MAX_ORDERS = 20; // the oldest; any others search again by themselves within 30 seconds

/**
 * A rider just became free: orders near them that found nobody search again now instead of after
 * their retry delay of up to 30 seconds. Only a shortcut: it never throws, nobody waits for it,
 * and without it the delayed job still runs. An order has one job, so waking it twice is harmless.
 */
export async function wakeOrdersNear(riderId: string): Promise<void> {
  try {
    const rider = await Rider.findById(riderId).select('location').lean();
    if (!rider?.location) return;
    const orders = await Order.find({
      status: OrderStatus.READY,
      assignedRiderId: null,
      dispatchStatus: DispatchStatus.NO_RIDER_AVAILABLE,
      restaurantLocation: {
        $geoWithin: {
          $centerSphere: [rider.location.coordinates, env.DISPATCH_MAX_RADIUS_METERS / EARTH_RADIUS_METERS],
        },
      },
    })
      .sort({ createdAt: 1 })
      .limit(MAX_ORDERS)
      .select('_id');
    
    for (const { id } of orders) {
      const job = await dispatchQueue.getJob(dispatchJobId(id));
      if (await job?.isDelayed()) await job!.promote();
    }
  } catch (error) {
    logger.warn('Could not wake waiting orders', { riderId, error: (error as Error).message });
  }
}
