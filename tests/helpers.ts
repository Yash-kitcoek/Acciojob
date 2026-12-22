import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { env } from '../src/config/env';
import { Order } from '../src/modules/orders/order.model';
import { Rider } from '../src/modules/riders/rider.model';
import { JWTPayload, OrderStatus } from '../src/shared/types';

export const PICKUP: [number, number] = [73.8567, 18.5204];

export function token(role: JWTPayload['role'], userId: string): string {
  return jwt.sign({ userId, role }, env.JWT_SECRET, {
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    expiresIn: '5m',
  });
}

export async function clearDatabase() {
  await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
}

let phone = 0;

export function createRider(overrides: Record<string, unknown> = {}) {
  return Rider.create({
    name: 'Test Rider',
    phoneNumber: `+91${++phone}`,
    passwordHash: 'hash',
    isOnline: true,
    location: { type: 'Point', coordinates: PICKUP },
    lastPingAt: new Date(),
    totalCapacityUnits: 5,
    availableCapacityUnits: 5,
    ...overrides,
  });
}

export function createOrder(overrides: Record<string, unknown> = {}) {
  return Order.create({
    customerId: 'customer-1',
    restaurantLocation: { type: 'Point', coordinates: PICKUP },
    deliveryLocation: { type: 'Point', coordinates: [73.87, 18.53] },
    capacityUnits: 2,
    status: OrderStatus.READY_FOR_DISPATCH,
    ...overrides,
  });
}

export async function waitFor(check: () => Promise<boolean>, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
