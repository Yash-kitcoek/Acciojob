import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { OutboxPublisher } from '../../src/events/outbox-publisher';
import { Order } from '../../src/modules/orders/order.model';
import { assignmentService } from '../../src/modules/dispatch/assignment.service';
import { DispatchAttempt } from '../../src/modules/dispatch/dispatch-attempt.model';
import { dispatchQueue } from '../../src/modules/dispatch/queue';
import { dispatchWorkerService } from '../../src/modules/dispatch/worker.service';
import { OrderStatus } from '../../src/shared/types';
import { clearDatabase, createOrder, createRider, waitFor } from '../helpers';

describe('Dispatch', () => {
  beforeEach(async () => {
    await clearDatabase();
    await dispatchQueue.obliterate({ force: true });
  });

  afterAll(async () => {
    await dispatchWorkerService.stop();
    await dispatchQueue.close();
  });

  it('picks the nearest eligible rider', async () => {
    const at = (lng: number) => ({ type: 'Point', coordinates: [lng, 18.5204] });
    await createRider({ location: at(73.8568), isOnline: false });
    await createRider({ location: at(73.8569), lastPingAt: new Date(Date.now() - 60000) });
    await createRider({ location: at(73.857), availableCapacityUnits: 1 });
    await createRider({ location: at(73.865) });
    const nearest = await createRider({ location: at(73.86) });
    const order = await createOrder();

    const result = await assignmentService.dispatchOrder(order.id);

    expect(result).toMatchObject({ success: true, riderId: nearest.id });
  });

  it('expands the search radius on later attempts', async () => {
    // About 5 km east of the restaurant: outside 3 km, inside 6 km
    await createRider({ location: { type: 'Point', coordinates: [73.904, 18.5204] } });
    const order = await createOrder();

    expect(await assignmentService.dispatchOrder(order.id, 1)).toMatchObject({
      success: false,
      retry: true,
    });
    expect((await assignmentService.dispatchOrder(order.id, 2)).success).toBe(true);
  });

  it('does not ask for a retry when the order is not dispatchable', async () => {
    const order = await createOrder({ status: OrderStatus.CANCELLED });
    const result = await assignmentService.dispatchOrder(order.id);
    expect(result.success).toBe(false);
    expect(result.retry).toBeUndefined();
  });

  it('queues a waiting order again when Redis lost its job', async () => {
    const lost = await createOrder();
    const assigned = await createOrder({ status: OrderStatus.ASSIGNED });
    const publisher = new OutboxPublisher();

    await publisher.requeueLostOrders(-1000);
    await publisher.requeueLostOrders(-1000);

    expect(await dispatchQueue.getJobCountByTypes('waiting')).toBe(1);
    expect(await dispatchQueue.getJob(`dispatch-${lost.id}`)).toBeDefined();
    expect(await dispatchQueue.getJob(`dispatch-${assigned.id}`)).toBeUndefined();
  });

  it('keeps retrying past the attempt limit until a rider appears', async () => {
    const order = await createOrder();
    dispatchWorkerService.start();
    await dispatchQueue.add('dispatch-order', { orderId: order.id, eventId: 'event-1' });

    // More tries than DISPATCH_RETRY_ATTEMPTS (5)
    await waitFor(async () => (await DispatchAttempt.countDocuments({ orderId: order.id })) > 5, 15000);
    expect((await Order.findById(order.id))!.status).toBe(OrderStatus.READY_FOR_DISPATCH);

    const rider = await createRider();
    await waitFor(
      async () => (await Order.findById(order.id))!.assignedRiderId === rider.id,
      12000
    );
  });
});
