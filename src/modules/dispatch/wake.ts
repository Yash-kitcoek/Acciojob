import { env } from '../../config/env';
import { logger } from '../../shared/logger';
import { DispatchStatus, OrderStatus } from '../../shared/types';
import { Order } from '../orders/order.model';
import { Rider } from '../riders/rider.model';
import { abandonedBefore, dispatchJobId, dispatchQueue } from './queue';

const EARTH_RADIUS_METERS = 6378100;
const MAX_ORDERS = 20; // the oldest; the others are searched for again by themselves

/**
 * A rider just became free: orders near them that found nobody search again now instead of after
 * their retry delay. An order whose search has stopped has no job any more and gets a new one.
 * Never throws and nobody waits for it: if it fails, the delayed job or the recovery check in
 * outbox-publisher.ts finds the order. An order has one job, so waking it twice is harmless.
 */
export async function wakeOrdersNear(riderId: string): Promise<void> {
  try {
    const rider = await Rider.findById(riderId).select('location').lean();
    if (!rider?.location) return;
    const orders = await Order.find({
      status: OrderStatus.READY,
      assignedRiderId: null,
      dispatchStatus: DispatchStatus.NO_RIDER_AVAILABLE,
      readyAt: { $gt: abandonedBefore() },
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
      const jobId = dispatchJobId(id);
      const job = await dispatchQueue.getJob(jobId);
      if (!job) await dispatchQueue.add('dispatch-order', { orderId: id, eventId: 'rider-free' }, { jobId });
      else if (await job.isDelayed()) await job.promote().catch(() => {}); // it just started by itself
    }
  } catch (error) {
    logger.warn('Could not wake waiting orders', { riderId, error: (error as Error).message });
  }
}
