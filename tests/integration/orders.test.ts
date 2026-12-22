import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { OutboxEvent } from '../../src/events/outbox.model';
import { assignmentService } from '../../src/modules/dispatch/assignment.service';
import { Assignment } from '../../src/modules/dispatch/assignment.model';
import { Order } from '../../src/modules/orders/order.model';
import { Rider } from '../../src/modules/riders/rider.model';
import { OrderStatus } from '../../src/shared/types';
import { clearDatabase, createOrder, createRider, PICKUP, token } from '../helpers';

const app = createApp();
const customer = token('customer', 'customer-1');

function post(path: string, bearer: string, body: object = {}) {
  return request(app).post(path).set('Authorization', `Bearer ${bearer}`).send(body);
}

async function assignedOrder() {
  const rider = await createRider();
  const order = await createOrder();
  await assignmentService.dispatchOrder(order.id);
  return { orderId: order.id as string, riderId: rider.id as string, rider: token('rider', rider.id) };
}

const capacity = async (riderId: string) => (await Rider.findById(riderId))!.availableCapacityUnits;

describe('Orders API', () => {
  beforeEach(clearDatabase);

  it('creates an order and queues dispatch through the outbox', async () => {
    const created = await post('/api/orders', customer, {
      restaurantLocation: { type: 'Point', coordinates: PICKUP },
      deliveryLocation: { type: 'Point', coordinates: [73.87, 18.53] },
      capacityUnits: 2,
    });
    expect(created.status).toBe(201);

    const { orderId } = created.body;
    const restaurant = token('restaurant', 'restaurant-1');
    const ready = await post(`/api/orders/${orderId}/ready`, restaurant);
    expect(ready.status).toBe(202);
    expect(await OutboxEvent.countDocuments({ aggregateId: orderId })).toBe(1);

    expect((await post(`/api/orders/${orderId}/ready`, restaurant)).status).toBe(409);
  });

  it('rejects bad input, missing tokens and wrong roles', async () => {
    const bad = { restaurantLocation: { type: 'Point', coordinates: [200, 0] }, capacityUnits: 0 };
    expect((await post('/api/orders', customer, bad)).status).toBe(400);
    expect((await request(app).post('/api/orders').send({})).status).toBe(401);
    expect((await post('/api/orders', token('rider', 'rider-1'))).status).toBe(403);
  });

  it('delivers an order and releases capacity once', async () => {
    const { orderId, riderId, rider } = await assignedOrder();
    expect(await capacity(riderId)).toBe(3);

    expect((await post(`/api/orders/${orderId}/deliver`, rider)).status).toBe(409);
    expect((await post(`/api/orders/${orderId}/pickup`, rider)).status).toBe(200);
    expect(await capacity(riderId)).toBe(3);

    const results = await Promise.all(
      Array.from({ length: 5 }, () => post(`/api/orders/${orderId}/deliver`, rider))
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
    expect(await capacity(riderId)).toBe(5);
    expect((await Assignment.findOne({ orderId }))!.status).toBe('COMPLETED');
  });

  it('cancels before pickup and releases capacity, but not after pickup', async () => {
    const first = await assignedOrder();
    expect((await post(`/api/orders/${first.orderId}/cancel`, customer)).status).toBe(200);
    expect(await capacity(first.riderId)).toBe(5);

    await clearDatabase();
    const second = await assignedOrder();
    await post(`/api/orders/${second.orderId}/pickup`, second.rider);
    expect((await post(`/api/orders/${second.orderId}/cancel`, customer)).status).toBe(409);
  });

  it("blocks other riders and customers from changing someone else's order", async () => {
    const { orderId } = await assignedOrder();
    expect((await post(`/api/orders/${orderId}/pickup`, token('rider', 'other'))).status).toBe(403);
    expect((await post(`/api/orders/${orderId}/cancel`, token('customer', 'other'))).status).toBe(403);
  });

  it('shows an order only to its customer and its assigned rider', async () => {
    const { orderId, rider } = await assignedOrder();
    const view = (bearer: string) =>
      request(app).get(`/api/orders/${orderId}`).set('Authorization', `Bearer ${bearer}`);

    expect((await view(customer)).status).toBe(200);
    expect((await view(rider)).status).toBe(200);
    expect((await view(token('customer', 'other'))).status).toBe(403);
    expect((await view(token('rider', 'other'))).status).toBe(403);
  });

  it('stays consistent when cancel races with dispatch', async () => {
    for (let i = 0; i < 10; i++) {
      await clearDatabase();
      const rider = await createRider();
      const order = await createOrder();
      const [, cancelled] = await Promise.all([
        assignmentService.dispatchOrder(order.id),
        post(`/api/orders/${order.id}/cancel`, customer),
      ]);
      expect(cancelled.status).toBe(200);
      expect((await Order.findById(order.id))!.status).toBe(OrderStatus.CANCELLED);
      expect(await capacity(rider.id)).toBe(5);
    }
  });
});
