import { createHmac } from 'crypto';
import mongoose from 'mongoose';
import { env } from '../src/config/env';
import { offerService } from '../src/modules/dispatch/offer.service';
import { signToken } from '../src/middleware/auth';
import { Order } from '../src/modules/orders/order.model';
import { Rider } from '../src/modules/riders/rider.model';
import { OrderStatus } from '../src/shared/types';

export const PICKUP: [number, number] = [73.8567, 18.5204];

export const token = signToken;

/** Builds an X-Signature header the way the payment provider does. */
export function signature(rawBody: string, t = Math.floor(Date.now() / 1000)) {
  const v1 = createHmac('sha256', env.PAYMENT_WEBHOOK_SECRET).update(`${t}.${rawBody}`).digest('hex');
  return `t=${t},v1=${v1}`;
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
    restaurantId: 'restaurant-1',
    total: 24900,
    restaurantLocation: { type: 'Point', coordinates: PICKUP },
    deliveryLocation: { type: 'Point', coordinates: [73.87, 18.53] },
    status: OrderStatus.READY,
    ...overrides,
  });
}

/** Dispatches the order and has the rider who was offered it accept. */
export async function dispatchAndAccept(orderId: string) {
  const { offer } = await offerService.dispatchOrder(orderId);
  return offerService.acceptOffer(offer!.id, offer!.riderId);
}

export async function waitFor(check: () => Promise<boolean>, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
