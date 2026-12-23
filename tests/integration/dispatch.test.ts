import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { OutboxPublisher } from '../../src/events/outbox-publisher';
import { DispatchAttempt } from '../../src/modules/dispatch/dispatch-attempt.model';
import { Offer } from '../../src/modules/dispatch/offer.model';
import { offerService } from '../../src/modules/dispatch/offer.service';
import { dispatchQueue } from '../../src/modules/dispatch/queue';
import { dispatchWorkerService } from '../../src/modules/dispatch/worker.service';
import { Order } from '../../src/modules/orders/order.model';
import { Rider } from '../../src/modules/riders/rider.model';
import { OfferStatus, OrderStatus } from '../../src/shared/types';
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
