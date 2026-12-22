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
  
  async updateLocation(
    riderId: string,
    longitude: number,
    latitude: number,
    deviceTimestamp: Date
  ): Promise<IRider> {
    const rider = await Rider.findById(riderId);
    
    if (!rider) {
      throw new NotFoundError('Rider');
    }
    
    const now = new Date();
    const maxClockSkew = env.LOCATION_MAX_CLOCK_SKEW_SECONDS * 1000;
    
    // Reject future timestamps beyond allowed clock skew
    if (deviceTimestamp.getTime() > now.getTime() + maxClockSkew) {
      throw new ValidationError('Location timestamp is too far in the future');
    }
    
    // Prevent out-of-order updates
    if (deviceTimestamp < rider.lastPingAt) {
      logger.warn('Stale location ping rejected', {
        riderId,
        deviceTimestamp,
        storedTimestamp: rider.lastPingAt,
      });
      return rider; // Silent ignore, don't update
    }
    
    // Conditional, so a newer ping saved since the read above is never overwritten
    const updated = await Rider.findOneAndUpdate(
      { _id: riderId, lastPingAt: { $lte: deviceTimestamp } },
      {
        location: { type: 'Point', coordinates: [longitude, latitude] },
        lastPingAt: deviceTimestamp,
      },
      { new: true }
    );
    if (!updated) return rider;
    
    logger.debug('Rider location updated', {
      riderId,
      location: updated.location,
      lastPingAt: updated.lastPingAt,
    });
    
    await this.notifyTrackedOrders(updated);
    
    return updated;
  }
  
  private async notifyTrackedOrders(rider: IRider): Promise<void> {
    try {
      const orders = await Order.find({
        assignedRiderId: rider.id,
        status: { $in: [OrderStatus.ASSIGNED, OrderStatus.PICKED_UP] },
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
  
  async findNearbyEligibleRiders(
    pickupLng: number,
    pickupLat: number,
    requiredCapacity: number,
    radiusMeters: number,
    maxCandidates: number
  ): Promise<IRider[]> {
    const freshnessCutoff = new Date(Date.now() - env.LOCATION_TTL_SECONDS * 1000);
    
    const riders = await Rider.find({
      location: {
        $near: {
          $geometry: {
            type: 'Point',
            coordinates: [pickupLng, pickupLat],
          },
          $maxDistance: radiusMeters,
        },
      },
      isOnline: true,
      lastPingAt: { $gte: freshnessCutoff },
      availableCapacityUnits: { $gte: requiredCapacity },
    })
      .limit(maxCandidates)
      .exec();
    
    return riders;
  }
}

export const riderService = new RiderService();
