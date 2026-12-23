import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { Assignment } from '../../src/modules/dispatch/assignment.model';
import { onOneRoute } from '../../src/modules/dispatch/batching';
import { DispatchAttempt } from '../../src/modules/dispatch/dispatch-attempt.model';
import { Offer } from '../../src/modules/dispatch/offer.model';
import { offerService } from '../../src/modules/dispatch/offer.service';
import { orderService } from '../../src/modules/orders/order.service';
import { Rider } from '../../src/modules/riders/rider.model';
import { OrderStatus } from '../../src/shared/types';
import { clearDatabase, createOrder, createRider, dispatchAndAccept, PICKUP, token } from '../helpers';

const [LNG, LAT] = PICKUP;
/** A point the given metres east and north of the restaurant. */
const at = (east: number, north = 0) => ({
  type: 'Point' as const,
  coordinates: [LNG + east / 105500, LAT + north / 111200] as [number, number],
});
const EAST = at(2000);
const FURTHER_EAST = at(3000, 100);
const WEST = at(-2000);

/** A rider on the way to the restaurant for one order going east, and a free rider who is nearer. */
async function onTheWay(carrierAt = at(400), overrides = {}) {
  const carrier = await createRider({ location: at(10), totalCapacityUnits: 2, availableCapacityUnits: 2, ...overrides });
  const first = await createOrder({ deliveryLocation: EAST });
  await dispatchAndAccept(first.id);
  await Rider.updateOne({ _id: carrier.id }, { location: carrierAt });
  const nearest = await createRider({ location: at(100) });
  return { carrier: carrier.id as string, nearest: nearest.id as string, first: first.id as string };
}
const offeredTo = async (overrides = {}) => {
  const order = await createOrder({ deliveryLocation: FURTHER_EAST, ...overrides });
  return (await offerService.dispatchOrder(order.id)).offer?.riderId;
};

describe('With batching off, the default', () => {
  it('asks the nearest rider, even when another collects an order for the same route', async () => {
    await clearDatabase();
    const { nearest } = await onTheWay();
    expect(await offeredTo()).toBe(nearest);
  });
});

describe('Batching two orders on one route', () => {
  beforeAll(() => { env.ENABLE_BATCHING = 'true'; });
  afterAll(() => { env.ENABLE_BATCHING = 'false'; });
  beforeEach(clearDatabase);

  it('knows whether two deliveries lie on one route', () => {
    const route = (a: { coordinates: [number, number] }, b: { coordinates: [number, number] }) =>
      onOneRoute(PICKUP, a.coordinates, b.coordinates);
    expect(route(EAST, FURTHER_EAST)).toBe(true);
    expect(route(FURTHER_EAST, EAST)).toBe(true); // the nearer one is delivered first
    expect(route(EAST, EAST)).toBe(true);
    expect(route(EAST, WEST)).toBe(false);
    expect(route(EAST, at(0, 2000))).toBe(false);
  });

  it('asks the rider who already collects an order for the same route, and says why', async () => {
    const { carrier, nearest } = await onTheWay();
    const order = await createOrder({ deliveryLocation: FURTHER_EAST });
    const { offer } = await offerService.dispatchOrder(order.id);
    expect(offer!.riderId).toBe(carrier);

    const [decision] = await DispatchAttempt.find({ orderId: order.id });
    expect(decision.candidates.map((c) => [c.riderId, c.decision, c.reason])).toEqual([
      [nearest, 'SKIPPED', 'BATCH_PREFERRED'],
      [carrier, 'OFFERED', 'SAME_ROUTE'],
    ]);
    const metrics = await request(createApp()).get('/api/ops/metrics').set('Authorization', `Bearer ${token('admin', 'a')}`);
    expect(metrics.body.last_24_hours).toMatchObject({ batched_offers: 1, reservation_conflicts: 0 });

    await offerService.acceptOffer(offer!.id, carrier);
    expect((await Rider.findById(carrier))!.availableCapacityUnits).toBe(0);
    expect(await Assignment.countDocuments({ riderId: carrier })).toBe(2);
  });

  it('asks the nearest rider when batching does not fit', async () => {
    for (const [name, prepare] of [
      ['other direction', async () => ({ ...(await onTheWay()), order: { deliveryLocation: WEST } })],
      ['other restaurant', async () => ({ ...(await onTheWay()), order: { restaurantId: 'restaurant-2' } })],
      ['much farther than the nearest rider', async () => ({ ...(await onTheWay(at(700))), order: {} })],
      ['no free slot', async () => ({ ...(await onTheWay(at(400), { totalCapacityUnits: 1, availableCapacityUnits: 1 })), order: {} })],
      ['silent for 60 seconds', async () => {
        const riders = await onTheWay();
        await Rider.updateOne({ _id: riders.carrier }, { lastPingAt: new Date(Date.now() - 61000) });
        return { ...riders, order: {} };
      }],
      ['already left the restaurant', async () => {
        const riders = await onTheWay();
        await orderService.updateStatus(riders.first, OrderStatus.PICKED_UP, { userId: 'a', role: 'admin' });
        return { ...riders, order: {} };
      }],
      ['already has two orders', async () => {
        const riders = await onTheWay(at(400), { totalCapacityUnits: 5, availableCapacityUnits: 5 });
        await Assignment.create({ orderId: 'second', riderId: riders.carrier, reservedUnits: 1 });
        return { ...riders, order: {} };
      }],
    ] as const) {
      await clearDatabase();
      const { nearest, order } = await prepare();
      expect([name, await offeredTo(order)]).toEqual([name, nearest]);
    }
  });

  it('moves on to the next rider when the batched offer expires', async () => {
    const { carrier, nearest } = await onTheWay();
    const order = await createOrder({ deliveryLocation: FURTHER_EAST });
    expect((await offerService.dispatchOrder(order.id)).offer!.riderId).toBe(carrier);
    await Offer.updateMany({ orderId: order.id }, { expiresAt: new Date() });
    await offerService.expireOverdueOffers();
    expect((await offerService.dispatchOrder(order.id)).offer!.riderId).toBe(nearest);
    expect((await Rider.findById(carrier))!.availableCapacityUnits).toBe(1);
  });

  it('never exceeds capacity when many orders want the same rider together', async () => {
    const { carrier } = await onTheWay();
    const orders = await Promise.all(Array.from({ length: 6 }, () => createOrder({ deliveryLocation: FURTHER_EAST })));
    // Every order is dispatched by several workers at once
    await Promise.all(orders.flatMap((o) => Array.from({ length: 5 }, () => offerService.dispatchOrder(o.id))));
    expect(await Offer.countDocuments({ riderId: carrier, orderId: { $in: orders.map((o) => o.id) } })).toBe(1);
    expect((await Rider.findById(carrier))!.availableCapacityUnits).toBe(0);
    for (const { id } of orders) expect(await Offer.countDocuments({ orderId: id })).toBeLessThanOrEqual(1);
    expect(await Offer.countDocuments({ orderId: { $in: orders.map((o) => o.id) } })).toBe(6);
  });
});
