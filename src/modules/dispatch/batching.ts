import { AssignmentStatus, OrderStatus } from '../../shared/types';
import { IOrder, Order } from '../orders/order.model';
import { NearbyRider } from '../riders/rider.service';
import { trackingService } from '../tracking/tracking.service';
import { Assignment } from './assignment.model';

type Point = [number, number];

const MAX_DETOUR_KM = 1; // about 3 minutes at the speed the ETA assumes
const MAX_EXTRA_METERS = 500; // how much farther away than the nearest rider

/** Whether one trip from the pickup to both, nearer first, is at most 1 km longer than to the farther alone. */
export function onOneRoute(pickup: Point, a: Point, b: Point): boolean {
  const [toA, toB] = [trackingService.distanceKm(pickup, a), trackingService.distanceKm(pickup, b)];
  return Math.min(toA, toB) + trackingService.distanceKm(a, b) - Math.max(toA, toB) <= MAX_DETOUR_KM;
}

/**
 * The eligible riders who are on their way to this restaurant for exactly one other order that
 * lies on the same route. This only decides who is asked first: the offer reserves the slot with
 * the same checks as any other, so a rider who changed meanwhile is simply passed over.
 */
export async function findRidersOnRoute(order: IOrder, candidates: NearbyRider[]): Promise<Set<string>> {
  const near = candidates.filter(
    ({ distanceMeters }) => distanceMeters <= candidates[0].distanceMeters + MAX_EXTRA_METERS
  );
  const active = await Assignment.find({
    riderId: { $in: near.map(({ id }) => id) },
    status: { $in: [AssignmentStatus.ASSIGNED, AssignmentStatus.PICKED_UP] },
  })
    .select('riderId')
    .lean();
  const carried = active.map(({ riderId }) => riderId);
  const withOne = carried.filter((id) => carried.indexOf(id) === carried.lastIndexOf(id));
  if (withOne.length === 0) return new Set();
  
  const orders = await Order.find({
    assignedRiderId: { $in: withOne },
    status: OrderStatus.READY, // not picked up yet
    restaurantId: order.restaurantId,
  })
    .select('assignedRiderId deliveryLocation')
    .lean();
  return new Set(
    orders
      .filter((other) =>
        onOneRoute(
          order.restaurantLocation.coordinates,
          order.deliveryLocation.coordinates,
          other.deliveryLocation.coordinates
        )
      )
      .map(({ assignedRiderId }) => assignedRiderId!)
  );
}
