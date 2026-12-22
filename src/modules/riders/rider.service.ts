import { Rider, IRider } from './rider.model';
import { Order } from '../orders/order.model';
import { trackingGateway } from '../tracking/tracking.gateway';
import { trackingService } from '../tracking/tracking.service';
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
      { new: true, runValidators: true }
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
      { location: { type: 'Point', coordinates: [lng, lat] }, lastPingAt: recordedAt },
      { new: true }
    );
    
    if (!rider) {
      if (!(await Rider.exists({ _id: riderId }))) {
        throw new NotFoundError('Rider');
      }
      return false;
    }
    
    await this.notifyTrackedOrders(rider);
    return true;
  }
  
  private async notifyTrackedOrders(rider: IRider): Promise<void> {
    try {
      const orders = await Order.find({
        assignedRiderId: rider.id,
        status: { $in: [OrderStatus.READY, OrderStatus.PICKED_UP] },
      });
      const [lng, lat] = rider.location.coordinates;
      
      for (const order of orders) {
        trackingGateway.broadcastLocationUpdate(order.id, {
          orderId: order.id,
          location: { lat, lng },
          recordedAt: rider.lastPingAt,
          orderStatus: order.status,
          etaMinutes: trackingService.calculateETA(
            rider.location.coordinates,
            order.deliveryLocation.coordinates
          ),
        });
      }
    } catch (error) {
      // The ping is already saved; a failed notification must not reject it
      logger.error('Failed to notify tracked orders', { riderId: rider.id, error });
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
