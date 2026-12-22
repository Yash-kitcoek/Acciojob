import { Rider, IRider } from './rider.model';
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
    
    // Update location atomically
    rider.location = {
      type: 'Point',
      coordinates: [longitude, latitude],
    };
    rider.lastPingAt = deviceTimestamp;
    
    await rider.save();
    
    logger.debug('Rider location updated', {
      riderId,
      location: rider.location,
      lastPingAt: rider.lastPingAt,
    });
    
    return rider;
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
