import { randomUUID } from 'crypto';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env';
import { redis } from '../../config/redis';
import { OutboxEvent } from '../../events/outbox.model';
import { AppError } from '../../shared/errors';
import { JWTPayload, OrderStatus } from '../../shared/types';
import { Assignment } from '../dispatch/assignment.model';
import { assignmentService } from '../dispatch/assignment.service';
import { DispatchAttempt } from '../dispatch/dispatch-attempt.model';
import { Order } from '../orders/order.model';
import { Rider } from '../riders/rider.model';

// Each visitor gets a city of their own, so one visitor's riders never take another's order.
const CITIES: { name: string; center: [number, number] }[] = [
  { name: 'Pune', center: [73.8567, 18.5204] },
  { name: 'Bengaluru', center: [77.5946, 12.9716] },
  { name: 'Hyderabad', center: [78.4744, 17.3753] },
  { name: 'Delhi', center: [77.2167, 28.6315] },
  { name: 'Ahmedabad', center: [72.5714, 23.0225] },
  { name: 'Jaipur', center: [75.8073, 26.9124] },
  { name: 'Lucknow', center: [80.9462, 26.8467] },
  { name: 'Indore', center: [75.8577, 22.7196] },
  { name: 'Nagpur', center: [79.0882, 21.1458] },
  { name: 'Coimbatore', center: [76.9558, 11.0168] },
  { name: 'Bhopal', center: [77.4126, 23.2599] },
  { name: 'Chandigarh', center: [76.7794, 30.7333] },
];

// Nearest first. The first three are deliberately not eligible.
const RIDERS = [
  { name: 'Asha', offset: [0.0022, 0.0012], isOnline: false, stale: false, available: 5 },
  { name: 'Bilal', offset: [-0.0035, 0.0022], isOnline: true, stale: true, available: 5 },
  { name: 'Chitra', offset: [0.0032, -0.0045], isOnline: true, stale: false, available: 1 },
  { name: 'Dev', offset: [-0.0068, -0.005], isOnline: true, stale: false, available: 5 },
  { name: 'Esha', offset: [0.0115, 0.0085], isOnline: true, stale: false, available: 5 },
];

const CLAIM_SECONDS = 30;

type Point = [number, number];
const offsetBy = ([lng, lat]: Point, [dLng, dLat]: number[]): Point => [lng + dLng, lat + dLat];
const geo = (coordinates: Point) => ({ type: 'Point' as const, coordinates });

function sign(role: JWTPayload['role'], userId: string): string {
  return jwt.sign({ userId, role }, env.JWT_SECRET, {
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    expiresIn: '2h',
  });
}

/** Deletes everything whose owner id starts with the prefix. */
async function clear(prefix: string): Promise<void> {
  const owned = new RegExp(`^${prefix}`);
  const orderIds = (await Order.find({ customerId: owned }).select('_id')).map((o) => o.id);
  await Promise.all([
    Order.deleteMany({ customerId: owned }),
    Rider.deleteMany({ phoneNumber: owned }),
    Assignment.deleteMany({ orderId: { $in: orderIds } }),
    DispatchAttempt.deleteMany({ orderId: { $in: orderIds } }),
    OutboxEvent.deleteMany({ aggregateId: { $in: orderIds } }),
  ]);
}

export class DemoService {
  /** Claims a free city, wipes what the last visitor left there and seeds fresh riders. */
  async createSession() {
    const cityIndex = await this.claimCity();
    const { name: city, center } = CITIES[cityIndex];
    const prefix = `demo-${cityIndex}-`;
    await clear(prefix);
    
    const riders = await Rider.create(
      RIDERS.map((rider) => ({
        name: rider.name,
        phoneNumber: `${prefix}${randomUUID()}`,
        passwordHash: 'demo-no-login',
        isOnline: rider.isOnline,
        location: geo(offsetBy(center, rider.offset)),
        lastPingAt: new Date(Date.now() - (rider.stale ? 10 * 60 * 1000 : 0)),
        totalCapacityUnits: 5,
        availableCapacityUnits: rider.available,
      }))
    );
    
    return {
      city,
      restaurant: center,
      destination: offsetBy(center, [0.014, -0.011]),
      locationTtlSeconds: env.LOCATION_TTL_SECONDS,
      customerToken: sign('customer', `${prefix}${randomUUID()}`),
      restaurantToken: sign('restaurant', `${prefix}restaurant`),
      riders: riders.map((rider, i) => ({
        riderId: rider.id,
        name: rider.name,
        location: rider.location.coordinates,
        isOnline: rider.isOnline,
        gpsOn: !RIDERS[i].stale,
        lastPingAt: rider.lastPingAt,
        totalCapacityUnits: rider.totalCapacityUnits,
        availableCapacityUnits: rider.availableCapacityUnits,
        token: sign('rider', rider.id),
      })),
    };
  }
  
  private async claimCity(): Promise<number> {
    const freshnessCutoff = new Date(Date.now() - CLAIM_SECONDS * 1000);
    
    for (let i = 0; i < CITIES.length; i++) {
      // The claim covers the gap until the new riders are pinging
      if (!(await redis.set(`demo:city:${i}`, '1', 'EX', CLAIM_SECONDS, 'NX'))) continue;
      const occupied = await Rider.exists({
        phoneNumber: new RegExp(`^demo-${i}-`),
        lastPingAt: { $gte: freshnessCutoff },
      });
      if (!occupied) return i;
    }
    throw new AppError('All demo cities are in use, try again in a minute', 503, 'DEMO_BUSY');
  }
  
  /** Runs the real dispatch code under contention and reports what ended up in the database. */
  async runRace(customerId: string) {
    const cityIndex = Number(customerId.split('-')[1]);
    const owner = `demo-${cityIndex}-race-${randomUUID()}`;
    // Far outside the visitor's dispatch radius, so the riders on the map stay out of it
    const sites = [1, 2].map((dLat) => offsetBy(CITIES[cityIndex].center, [0, dLat * 0.5]));
    
    const rider = (site: Point, units: number) =>
      Rider.create({
        name: 'Race rider',
        phoneNumber: `${owner}-${units}`,
        passwordHash: 'demo-no-login',
        isOnline: true,
        location: geo(site),
        lastPingAt: new Date(),
        totalCapacityUnits: units,
        availableCapacityUnits: units,
      });
    const order = (site: Point, capacityUnits: number) =>
      Order.create({
        customerId: owner,
        restaurantLocation: geo(site),
        deliveryLocation: geo(site),
        capacityUnits,
        status: OrderStatus.READY_FOR_DISPATCH,
      });
    const left = async (id: string) => (await Rider.findById(id))!.availableCapacityUnits;
    
    try {
      const startedAt = Date.now();
      const [solo, soloOrder] = await Promise.all([rider(sites[0], 10), order(sites[0], 1)]);
      const attempts = 100;
      await Promise.all(
        Array.from({ length: attempts }, () => assignmentService.dispatchOrder(soloOrder.id))
      );
      
      const [shared, first, second] = await Promise.all([
        rider(sites[1], 3),
        order(sites[1], 2),
        order(sites[1], 2),
      ]);
      await Promise.all([first, second].map((o) => assignmentService.dispatchOrder(o.id)));
      
      return {
        sameOrder: {
          attempts,
          assignments: await Assignment.countDocuments({ orderId: soloOrder.id }),
          capacityBefore: 10,
          capacityAfter: await left(solo.id),
        },
        lastSlot: {
          orders: 2,
          unitsEach: 2,
          assignments: await Assignment.countDocuments({ orderId: { $in: [first.id, second.id] } }),
          capacityBefore: 3,
          capacityAfter: await left(shared.id),
        },
        durationMs: Date.now() - startedAt,
      };
    } finally {
      await clear(owner);
    }
  }
}

export const demoService = new DemoService();
