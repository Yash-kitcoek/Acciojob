import { Order } from '../orders/order.model';
import { isFresh, Rider } from '../riders/rider.model';
import { NotFoundError } from '../../shared/errors';
import { OrderStatus } from '../../shared/types';
import { env } from '../../config/env';

type Coordinates = [number, number];

export interface TrackingSnapshot {
  order_id: string;
  status: string;
  dispatch_status: string;
  rider: { lat: number; lng: number; recorded_at: Date; is_stale: boolean } | null;
  /** Straight-line estimate; null when there is no fresh rider position to base it on. */
  eta_minutes: number | null;
}

export class TrackingService {
  async getSnapshot(orderId: string): Promise<TrackingSnapshot> {
    const order = await Order.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order');
    }
    
    const active = [OrderStatus.READY, OrderStatus.PICKED_UP].includes(order.status);
    const rider =
      active && order.assignedRiderId ? await Rider.findById(order.assignedRiderId) : null;
    const base = {
      order_id: order.id,
      status: order.status,
      dispatch_status: order.dispatchStatus,
    };
    if (!rider?.location || !rider.lastPingAt) {
      return { ...base, rider: null, eta_minutes: null };
    }
    
    const [lng, lat] = rider.location.coordinates;
    const isStale = !isFresh(rider);
    // Before pickup the rider still has to go to the restaurant first
    const stops: Coordinates[] =
      order.status === OrderStatus.READY ? [order.restaurantLocation.coordinates] : [];
    return {
      ...base,
      rider: { lat, lng, recorded_at: rider.lastPingAt, is_stale: isStale },
      eta_minutes: isStale
        ? null
        : this.calculateETA([[lng, lat], ...stops, order.deliveryLocation.coordinates]),
    };
  }
  
  /**
   * Minutes to travel through the points in straight lines at an assumed speed.
   * This is a simple estimate - road routing would be more accurate.
   */
  calculateETA(path: Coordinates[]): number {
    const distanceKm = path
      .slice(1)
      .reduce((sum, point, i) => sum + this.distanceKm(path[i], point), 0);
    const minutes =
      Math.ceil((distanceKm / env.ETA_ASSUMED_SPEED_KMPH) * 60) + env.ETA_BUFFER_MINUTES;
    return Math.max(minutes, env.ETA_MIN_MINUTES);
  }
  
  /** Straight-line (haversine) distance. */
  distanceKm([lon1, lat1]: Coordinates, [lon2, lat2]: Coordinates): number {
    const R = 6371; // Earth's radius in km
    const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
    const dLat = toRadians(lat2 - lat1);
    const dLon = toRadians(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
}

export const trackingService = new TrackingService();
