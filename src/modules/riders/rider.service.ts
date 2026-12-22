import { Rider, IRider } from './rider.model';
import { Order } from '../orders/order.model';
import { trackingHub } from '../tracking/tracking.hub';
import { OrderStatus } from '../../shared/types';
import { NotFoundError, ValidationError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { env } from '../../config/env';

export class RiderService {
  async getRider(riderId: string): Promise<IRider> {
    const rider = await Rider.findById(riderId);
    if (!rider) {
      throw new NotFoundError('Rider');
    }
    return rider;
  }
  
  async updateAvailability(riderId: string, isOnline: boolean): Promise<IRider> {
    const rider = await Rider.findByIdAndUpdate(
      riderId,
      { isOnline },
      { returnDocument: 'after', runValidators: true }
    );
    
    if (!rider) {
      throw new NotFoundError('Rider');
    }
    
    logger.info('Rider availability updated', { riderId, isOnline });
    return rider;
  }
  
  /** Saves the ping unless a newer one is already stored. Returns whether it was saved. */
  async updateLocation(riderId: string, lng: number, lat: number, recordedAt: Date): Promise<boolean> {
    // Reject future timestamps beyond allowed clock skew
    if (recordedAt.getTime() > Date.now() + env.LOCATION_MAX_CLOCK_SKEW_SECONDS * 1000) {
      throw new ValidationError('Location timestamp is too far in the future');
    }
    
    const rider = await Rider.findOneAndUpdate(
      { _id: riderId, lastPingAt: { $lte: recordedAt } },
      { location: { type: 'Point', coordinates: [lng, lat] }, lastPingAt: recordedAt }
    )
      .select('availableCapacityUnits totalCapacityUnits')
      .lean();
    
    if (!rider) {
      if (!(await Rider.exists({ _id: riderId }))) {
        throw new NotFoundError('Rider');
      }
      return false;
    }
    
    // A rider with every slot free carries nothing, so nobody is watching them
    if (rider.availableCapacityUnits < rider.totalCapacityUnits) {
      await this.notifyTrackedOrders(riderId);
    }
    return true;
  }
  
  private async notifyTrackedOrders(riderId: string): Promise<void> {
    try {
      const orders = await Order.find({
        assignedRiderId: riderId,
        status: { $in: [OrderStatus.READY, OrderStatus.PICKED_UP] },
      }).select('_id');
      for (const order of orders) trackingHub.notify(order.id);
    } catch (error) {
      // The ping is already saved; a failed notification must not reject it
      logger.error('Failed to notify tracked orders', { riderId, error });
    }
  }
  
  /** Online, heard from recently, with room, and not excluded; nearest first. */
  async findNearbyEligibleRiders(
    [lng, lat]: [number, number],
    requiredCapacity: number,
    radiusMeters: number,
    excludedRiderIds: string[]
  ): Promise<IRider[]> {
    return Rider.find({
      _id: { $nin: excludedRiderIds },
      location: {
        $near: {
          $geometry: { type: 'Point', coordinates: [lng, lat] },
          $maxDistance: radiusMeters,
        },
      },
      isOnline: true,
      lastPingAt: { $gte: new Date(Date.now() - env.LOCATION_TTL_SECONDS * 1000) },
      availableCapacityUnits: { $gte: requiredCapacity },
    }).limit(env.DISPATCH_MAX_CANDIDATES);
  }
}

export const riderService = new RiderService();
