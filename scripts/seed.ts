/**
 * Adds demo riders, a restaurant and an order for local use. Running it again resets those
 * records and touches nothing else. It refuses any database that is not on this computer.
 */
import mongoose from 'mongoose';
import { connectDatabase } from '../src/config/database';
import { env } from '../src/config/env';
import { Order } from '../src/modules/orders/order.model';
import { Restaurant } from '../src/modules/restaurants/restaurant.model';
import { Rider } from '../src/modules/riders/rider.model';
import { logger } from '../src/shared/logger';
import { OrderStatus } from '../src/shared/types';

const point = (lng: number, lat: number) => ({ type: 'Point', coordinates: [lng, lat] });
const CENTER = point(73.8567, 18.5204); // Pune
const RESTAURANT_ID = '673d4f8e1234567890abce01';
const ORDER_ID = '673d4f8e1234567890abc001';
const RIDERS = [
  { _id: '673d4f8e1234567890abcd01', name: 'Rider One', isOnline: true, location: CENTER, units: 5 },
  { _id: '673d4f8e1234567890abcd02', name: 'Rider Two', isOnline: true, location: point(73.86, 18.525), units: 3 },
  { _id: '673d4f8e1234567890abcd03', name: 'Rider Three', isOnline: false, location: point(73.85, 18.518), units: 4 },
];

/** Why this database must not be seeded, or null when it may be. */
export function seedRefusal(nodeEnv: string, uri: string): string | null {
  if (nodeEnv === 'production') return 'NODE_ENV is production';
  const hosts = /^mongodb:\/\/(?:[^@/]*@)?([^/?]+)/.exec(uri)?.[1].split(',') ?? [];
  const local = hosts.length > 0 && hosts.every((host) => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host));
  return local ? null : 'the database is not on this computer';
}

export async function seed(): Promise<void> {
  const put = { upsert: true, runValidators: true, setDefaultsOnInsert: true };
  await Promise.all(
    RIDERS.map(({ _id, units, ...rider }) =>
      Rider.updateOne(
        { _id },
        {
          ...rider,
          phoneNumber: `seed-${_id}`,
          lastPingAt: new Date(),
          totalCapacityUnits: units,
          availableCapacityUnits: units,
        },
        put
      )
    )
  );
  await Restaurant.updateOne({ _id: RESTAURANT_ID }, { name: 'Demo Restaurant', location: CENTER }, put);
  await Order.updateOne(
    { _id: ORDER_ID },
    {
      customerId: 'customer-demo-123',
      restaurantId: RESTAURANT_ID,
      items: [{ name: 'Paneer thali', quantity: 1, price: 24900 }],
      total: 24900,
      restaurantLocation: CENTER,
      deliveryLocation: point(73.87, 18.53),
      status: OrderStatus.PLACED,
    },
    put
  );
}

async function main() {
  const refusal = seedRefusal(env.NODE_ENV, env.MONGODB_URI);
  if (refusal) throw new Error(`Not seeding: ${refusal}`);
  await connectDatabase();
  await seed();
  logger.info(`Seeded ${mongoose.connection.name}: ${RIDERS.length} riders, 1 restaurant, order ${ORDER_ID}`);
  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((error) => {
    logger.error('Seed failed:', error);
    process.exitCode = 1;
  });
}
