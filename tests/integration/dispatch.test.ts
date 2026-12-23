import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { env } from '../../src/config/env';
import { OutboxPublisher } from '../../src/events/outbox-publisher';
import { Assignment } from '../../src/modules/dispatch/assignment.model';
import { DispatchAttempt } from '../../src/modules/dispatch/dispatch-attempt.model';
import { Offer } from '../../src/modules/dispatch/offer.model';
import { offerService } from '../../src/modules/dispatch/offer.service';
import { dispatchJobId, dispatchQueue } from '../../src/modules/dispatch/queue';
import { dispatchWorkerService } from '../../src/modules/dispatch/worker.service';
import { getMetrics } from '../../src/modules/ops/ops.service';
import { Order } from '../../src/modules/orders/order.model';
import { orderService } from '../../src/modules/orders/order.service';
import { Rider } from '../../src/modules/riders/rider.model';
import { riderService } from '../../src/modules/riders/rider.service';
import { AssignmentStatus, DispatchStatus, OfferStatus, OrderStatus } from '../../src/shared/types';
import { clearDatabase, createOrder, createRider, waitFor } from '../helpers';

const at = (lng: number) => ({ type: 'Point', coordinates: [lng, 18.5204] });
const dispatchStatus = async (orderId: string) => (await Order.findById(orderId))!.dispatchStatus;

describe('Dispatch', () => {
  const publisher = new OutboxPublisher();

  beforeEach(async () => {
    await clearDatabase();
    await dispatchQueue.obliterate({ force: true });
  });

  afterAll(async () => {
    await publisher.stop();
    await dispatchWorkerService.stop();
    await dispatchQueue.close();
  });

  it('offers to the nearest rider who is online, seen within 60 seconds and has room', async () => {
    const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);
    await createRider({ location: at(73.8568), isOnline: false });
    await createRider({ location: at(73.8569), lastPingAt: ago(61) });
    await createRider({ location: at(73.857), availableCapacityUnits: 0 });
    await createRider({ location: at(73.865) });
    const nearest = await createRider({ location: at(73.86), lastPingAt: ago(55) });
    const order = await createOrder();

    const { offer } = await offerService.dispatchOrder(order.id);

    expect(offer).toMatchObject({ riderId: nearest.id, status: OfferStatus.PENDING });
    expect(offer!.expiresAt.getTime() - Date.now()).toBeGreaterThan(29000);
    expect(offer!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(30000);
    // An offer is not an assignment
    expect(await Order.findById(order.id)).toMatchObject({ dispatchStatus: 'OFFER_PENDING' });
    expect((await Order.findById(order.id))!.assignedRiderId).toBeUndefined();
  });

  it('expands the search radius on later attempts', async () => {
    // About 5 km east of the restaurant: outside 3 km, inside 6 km
    await createRider({ location: at(73.904) });
    const order = await createOrder();

    expect(await offerService.dispatchOrder(order.id, 1)).toMatchObject({ retry: true });
    expect(await dispatchStatus(order.id)).toBe('NO_RIDER_AVAILABLE');
    expect((await offerService.dispatchOrder(order.id, 2)).offer).toBeDefined();
  });

  it('does not retry an order that is cancelled or has waited too long', async () => {
    const cancelled = await createOrder({ status: OrderStatus.CANCELLED });
    expect((await offerService.dispatchOrder(cancelled.id)).retry).toBeFalsy();
    const old = await createOrder({ readyAt: new Date(Date.now() - 61 * 60000) });
    expect((await offerService.dispatchOrder(old.id)).retry).toBe(false);
  });

  it('moves an expired offer to the next rider and never back to the first', async () => {
    const first = await createRider({ location: at(73.857) });
    const second = await createRider({ location: at(73.86) });
    const order = await createOrder();
    dispatchWorkerService.start();
    await publisher.start();
    await dispatchQueue.add('dispatch-order', { orderId: order.id, eventId: 'e' });
    const pendingFor = (riderId: string) => async () =>
      Boolean(await Offer.exists({ orderId: order.id, riderId, status: OfferStatus.PENDING }));

    await waitFor(pendingFor(first.id));
    await Offer.updateMany({ orderId: order.id }, { expiresAt: new Date() });
    await waitFor(pendingFor(second.id), 8000);
    expect((await Rider.findById(first.id))!.availableCapacityUnits).toBe(5);

    await Offer.updateMany({ orderId: order.id, status: OfferStatus.PENDING }, { expiresAt: new Date() });
    await waitFor(async () => (await dispatchStatus(order.id)) === 'NO_RIDER_AVAILABLE', 8000);
    expect(await Offer.countDocuments({ orderId: order.id })).toBe(2);
    expect((await Rider.findById(second.id))!.availableCapacityUnits).toBe(5);
  });

  it('keeps retrying past the attempt limit until a rider appears', async () => {
    const order = await createOrder();
    dispatchWorkerService.start();
    await dispatchQueue.add('dispatch-order', { orderId: order.id, eventId: 'event-1' });

    // More tries than DISPATCH_RETRY_ATTEMPTS (5)
    await waitFor(async () => (await DispatchAttempt.countDocuments({ orderId: order.id })) > 5, 15000);
    const rider = await createRider();
    await waitFor(
      async () => Boolean(await Offer.exists({ orderId: order.id, riderId: rider.id })),
      12000
    );
  });

  it('searches again at once when a rider goes online, pings after silence or delivers', async () => {
    const backoff = env.DISPATCH_RETRY_BACKOFF_MS;
    env.DISPATCH_RETRY_BACKOFF_MS = 25000; // so only waking can explain a quick offer
    dispatchWorkerService.start();
    const silent = new Date(Date.now() - 90000);
    const admin = { userId: 'a', role: 'admin' } as const;
    const busy = { status: OrderStatus.PICKED_UP, assignedRiderId: 'set below' };
    try {
      for (const [overrides, becomeFree] of [
        [{ isOnline: false }, (id: string) => riderService.goOnline(id)],
        [{ lastPingAt: silent }, (id: string) => riderService.updateLocation(id, 73.8567, 18.5204, new Date())],
        [{ availableCapacityUnits: 4, totalCapacityUnits: 5 }, async (id: string) => {
          const carried = await createOrder({ ...busy, assignedRiderId: id });
          await Assignment.create({ orderId: carried.id, riderId: id, status: AssignmentStatus.PICKED_UP, reservedUnits: 1 });
          await orderService.updateStatus(carried.id, OrderStatus.DELIVERED, admin);
        }],
      ] as const) {
        await clearDatabase();
        const rider = await createRider(overrides);
        const order = await createOrder({ capacityUnits: 5 });
        await dispatchQueue.add('dispatch-order', { orderId: order.id, eventId: 'e' }, { jobId: dispatchJobId(order.id) });
        await waitFor(async () => (await dispatchQueue.getJobCountByTypes('delayed')) === 1);
        await becomeFree(rider.id);
        await waitFor(async () => Boolean(await Offer.exists({ orderId: order.id, riderId: rider.id })));
      }
    } finally {
      env.DISPATCH_RETRY_BACKOFF_MS = backoff;
    }
  });

  it('serves more waiting orders than one wake-up covers, without leaving any behind', async () => {
    const orders = await Promise.all(Array.from({ length: 30 }, () => createOrder({ readyAt: new Date(Date.now() - 5000) })));
    dispatchWorkerService.start();
    for (const { id } of orders) {
      await dispatchQueue.add('dispatch-order', { orderId: id, eventId: 'e' }, { jobId: dispatchJobId(id) });
    }
    await waitFor(async () => (await Order.countDocuments({ dispatchStatus: DispatchStatus.NO_RIDER_AVAILABLE })) === 30, 10000);
    expect((await getMetrics()).now.oldest_waiting_ms).toBeGreaterThanOrEqual(5000);
    const rider = await createRider({ isOnline: false, totalCapacityUnits: 30, availableCapacityUnits: 30 });
    await riderService.goOnline(rider.id);
    await waitFor(async () => (await Offer.countDocuments({ riderId: rider.id })) === 30, 20000);
  });

  it('queues a waiting order again when Redis lost its job', async () => {
    await dispatchWorkerService.stop();
    const readyAt = new Date();
    const lost = await createOrder({ readyAt });
    const assigned = await createOrder({ readyAt, assignedRiderId: 'rider-1' });

    await publisher.requeueLostOrders(-1000);
    await publisher.requeueLostOrders(-1000);

    expect(await dispatchQueue.getJobCountByTypes('waiting')).toBe(1);
    expect(await dispatchQueue.getJob(`dispatch-${lost.id}`)).toBeDefined();
    expect(await dispatchQueue.getJob(`dispatch-${assigned.id}`)).toBeUndefined();
  });
});
