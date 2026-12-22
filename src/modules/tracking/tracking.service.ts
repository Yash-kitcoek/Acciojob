import { Order } from '../orders/order.model';
import { Rider } from '../riders/rider.model';
import { NotFoundError } from '../../shared/errors';
import { env } from '../../config/env';

export interface TrackingSnapshot {
  orderId: string;
  status: string;
  rider: {
    location: {
      latitude: number;
      longitude: number;
    };
    lastPingAt: Date;
  } | null;
  etaMinutes: number | null;
}

export class TrackingService {
  async getTrackingSnapshot(orderId: string): Promise<TrackingSnapshot> {
    const order = await Order.findById(orderId);
    
    if (!order) {
      throw new NotFoundError('Order');
    }
    
    if (!order.assignedRiderId) {
      return {
        orderId,
        status: order.status,
        rider: null,
        etaMinutes: null,
      };
    }
    
    const rider = await Rider.findById(order.assignedRiderId);
    
    if (!rider) {
      return {
        orderId,
        status: order.status,
        rider: null,
        etaMinutes: null,
      };
    }
    
    const eta = this.calculateETA(
      rider.location.coordinates,
      order.deliveryLocation.coordinates
    );
    
    return {
      orderId,
      status: order.status,
      rider: {
        location: {
          latitude: rider.location.coordinates[1],
          longitude: rider.location.coordinates[0],
        },
        lastPingAt: rider.lastPingAt,
      },
      etaMinutes: eta,
    };
  }
  
  /**
   * Calculate ETA using straight-line distance (Haversine) and assumed speed.
   * This is a simple estimate - road routing would be more accurate.
   */
  calculateETA(
    riderCoords: [number, number],
    destinationCoords: [number, number]
  ): number {
    const distanceKm = this.haversineDistance(
      riderCoords[1],
      riderCoords[0],
      destinationCoords[1],
      destinationCoords[0]
    );
    
    const timeHours = distanceKm / env.ETA_ASSUMED_SPEED_KMPH;
    const timeMinutes = Math.ceil(timeHours * 60) + env.ETA_BUFFER_MINUTES;
    
    // Apply minimum ETA
    return Math.max(timeMinutes, env.ETA_MIN_MINUTES);
  }
  
  /**
   * Haversine distance in kilometers between two lat/lng points.
   */
  private haversineDistance(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number
  ): number {
    const R = 6371; // Earth's radius in km
    const dLat = this.toRadians(lat2 - lat1);
    const dLon = this.toRadians(lon2 - lon1);
    
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(this.toRadians(lat1)) *
        Math.cos(this.toRadians(lat2)) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }
  
  private toRadians(degrees: number): number {
    return (degrees * Math.PI) / 180;
  }
}

export const trackingService = new TrackingService();
