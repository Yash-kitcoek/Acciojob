import { Types } from 'mongoose';
import { onlineCutoff, Rider, IRider } from './rider.model';
import { Order } from '../orders/order.model';
import { wakeOrdersNear } from '../dispatch/wake';
import { trackingHub } from '../tracking/tracking.hub';
import { OrderStatus } from '../../shared/types';
import { NotFoundError, ValidationError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { env } from '../../config/env';

export interface NearbyRider {
  id: string;
  distanceMeters: number;
  isOnline: boolean;
  lastPingAt: Date;
  availableCapacityUnits: number;
}

const FORGET_AFTER_MS = 10 * 60 * 1000;

export class RiderService {
  async getRider(riderId: string): Promise<IRider> {
    const rider = await Rider.findById(riderId);
    if (!rider) {
      throw new NotFoundError('Rider');
    }
    return rider;
  }
  
  /** Going offline is offerService.takeRiderOffline, because it also passes on open offers. */
  async goOnline(riderId: string): Promise<IRider> {
    const rider = await Rider.findByIdAndUpdate(riderId, { isOnline: true }, { returnDocument: 'after' });
    if (!rider) {
      throw new NotFoundError('Rider');
    }
    logger.info('Rider went online', { riderId });
    void wakeOrdersNear(riderId);
    return rider;
  }
  
  /**
   * Saves the ping unless a newer one is already stored. Returns whether it was saved.
   *
   * The phone's clock only puts pings in order. Being online depends on when the server heard from
   * the rider, so a wrong clock can neither keep a silent rider online nor drop an active one.
   * After 60 seconds of silence any ping counts, so a clock that was set back recovers by itself.
   */
  async updateLocation(riderId: string, lng: number, lat: number, recordedAt: Date): Promise<boolean> {
    // Reject future timestamps beyond allowed clock skew
    if (recordedAt.getTime() > Date.now() + env.LOCATION_MAX_CLOCK_SKEW_SECONDS * 1000) {
      throw new ValidationError('Location timestamp is too far in the future');
    }
    
    const rider = await Rider.findOneAndUpdate(
      {
        _id: riderId,
        $or: [
          { recordedAt: null },
          { recordedAt: { $lte: recordedAt } },
          { lastPingAt: { $lte: onlineCutoff() } },
        ],
      },
      { location: { type: 'Point', coordinates: [lng, lat] }, recordedAt, lastPingAt: new Date() }
    )
      .select('availableCapacityUnits totalCapacityUnits isOnline lastPingAt')
      .lean();
    
    if (!rider) {
      if (!(await Rider.exists({ _id: riderId }))) {
        throw new NotFoundError('Rider');
      }
      return false;
    }
    
    // This is the rider before the ping, so it shows whether the ping ended a silence
    if (rider.isOnline && rider.lastPingAt <= onlineCutoff()) void wakeOrdersNear(riderId);
    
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
      for (const order of orders) trackingHub.orderChanged(order.id);
    } catch (error) {
      // The ping is already saved; a failed notification must not reject it
      logger.error('Failed to notify tracked orders', { riderId, error });
    }
  }
  
  /** Online, heard from recently, with room, and not excluded; nearest first. */
  async findNearbyEligibleRiders(
    pickup: [number, number],
    requiredCapacity: number,
    radiusMeters: number,
    excludedRiderIds: string[]
  ): Promise<NearbyRider[]> {
    return this.searchNear(pickup, radiusMeters, excludedRiderIds, env.DISPATCH_MAX_CANDIDATES, {
      isOnline: true,
      lastPingAt: { $gt: onlineCutoff() },
      availableCapacityUnits: { $gte: requiredCapacity },
    });
  }
  
  /** Everyone nearby, eligible or not, except riders who stopped pinging long ago. */
  async findNearbyRiders(
    pickup: [number, number],
    radiusMeters: number,
    excludedRiderIds: string[],
    limit: number
  ): Promise<NearbyRider[]> {
    return this.searchNear(pickup, radiusMeters, excludedRiderIds, limit, {
      lastPingAt: { $gt: new Date(Date.now() - FORGET_AFTER_MS) },
    });
  }
  
  private async searchNear(
    pickup: [number, number],
    maxDistance: number,
    excludedRiderIds: string[],
    limit: number,
    query: object
  ): Promise<NearbyRider[]> {
    const riders = await Rider.aggregate<NearbyRider & { _id: Types.ObjectId }>([
      {
        $geoNear: {
          near: { type: 'Point', coordinates: pickup },
          key: 'location',
          distanceField: 'distanceMeters',
          maxDistance,
          query: { ...query, _id: { $nin: excludedRiderIds.map((id) => new Types.ObjectId(id)) } },
        },
      },
      { $limit: limit },
      { $project: { isOnline: 1, lastPingAt: 1, availableCapacityUnits: 1, distanceMeters: 1 } },
    ]);
    return riders.map(({ _id, ...rider }) => ({
      ...rider,
      id: _id.toString(),
      distanceMeters: Math.round(rider.distanceMeters),
    }));
  }
}

export const riderService = new RiderService();
