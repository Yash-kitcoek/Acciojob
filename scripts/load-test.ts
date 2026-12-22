/**
 * Measures how long orders wait between "ready" and "assigned" while the real worker and
 * publisher run. Start them first, against a database you can throw away: this deletes it.
 *   MONGODB_URI=.../tomato_live_load npm run test:load -- [orders] [orders per second]
 */
import mongoose from 'mongoose';
import { env } from '../src/config/env';
import { redis } from '../src/config/redis';
import { Assignment } from '../src/modules/dispatch/assignment.model';
import { Order } from '../src/modules/orders/order.model';
import { orderService } from '../src/modules/orders/order.service';
import { OrderStatus } from '../src/shared/types';
import { Rider } from '../src/modules/riders/rider.model';

const total = Number(process.argv[2] ?? 300);
const perSecond = Number(process.argv[3] ?? 20);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const near = (): [number, number] => [
  73.8567 + (Math.random() - 0.5) * 0.04,
  18.5204 + (Math.random() - 0.5) * 0.04,
];

async function main() {
  await mongoose.connect(env.MONGODB_URI);
  if (!mongoose.connection.name.endsWith('_load')) {
    throw new Error('Refusing to run: the database name must end with _load');
  }
  await Promise.all([Order.deleteMany({}), Rider.deleteMany({}), Assignment.deleteMany({})]);
  await Rider.insertMany(
    Array.from({ length: Math.ceil(total / 4) }, (_, i) => ({
      name: `Rider ${i}`,
      phoneNumber: `load-${i}`,
      passwordHash: 'none',
      isOnline: true,
      location: { type: 'Point', coordinates: near() },
      // Within the allowed clock skew for the whole run, so riders stay fresh without pinging
      lastPingAt: new Date(Date.now() + 10 * 60 * 1000),
      totalCapacityUnits: 5,
      availableCapacityUnits: 5,
    }))
  );
  
  const readyAt = new Map<string, number>();
  const placed: Promise<void>[] = [];
  for (let i = 0; i < total; i++) {
    placed.push(
      (async () => {
        const point = () => ({ type: 'Point' as const, coordinates: near() });
        const order = await Order.create({
          customerId: 'load',
          restaurantId: 'load',
          total: 100,
          status: OrderStatus.ACCEPTED,
          restaurantLocation: point(),
          deliveryLocation: point(),
        });
        await orderService.updateStatus(order.id, OrderStatus.READY, {
          userId: 'load',
          role: 'admin',
        });
        readyAt.set(order.id, Date.now());
      })()
    );
    await sleep(1000 / perSecond);
  }
  await Promise.all(placed);
  
  const deadline = Date.now() + 40000;
  while ((await Assignment.countDocuments()) < total && Date.now() < deadline) await sleep(200);
  
  const assignments = await Assignment.find();
  const waits = assignments
    .map((a) => a.createdAt.getTime() - readyAt.get(a.orderId)!)
    .sort((a, b) => a - b);
  const percentile = (p: number) => waits[Math.min(waits.length - 1, Math.floor(waits.length * p))];
  const overbooked = await Rider.countDocuments({ availableCapacityUnits: { $lt: 0 } });
  const [{ reserved }] = await Assignment.aggregate([
    { $group: { _id: null, reserved: { $sum: '$reservedUnits' } } },
  ]);
  const [{ used }] = await Rider.aggregate([
    { $group: { _id: null, used: { $sum: { $subtract: ['$totalCapacityUnits', '$availableCapacityUnits'] } } } },
  ]);
  
  console.log({
    orders: total,
    ordersPerSecond: perSecond,
    assigned: assignments.length,
    waitMs: { p50: percentile(0.5), p95: percentile(0.95), max: waits[waits.length - 1] },
    ridersBelowZero: overbooked,
    capacityMatchesAssignments: reserved === used,
  });
  
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
  if (assignments.length !== total || overbooked || reserved !== used) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
