import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { OutboxEvent } from '../../src/events/outbox.model';
import { assignmentService } from '../../src/modules/dispatch/assignment.service';
import { Assignment } from '../../src/modules/dispatch/assignment.model';
import { Order } from '../../src/modules/orders/order.model';
import { Restaurant } from '../../src/modules/restaurants/restaurant.model';
import { Rider } from '../../src/modules/riders/rider.model';
import { OrderStatus } from '../../src/shared/types';
import { clearDatabase, createOrder, createRider, PICKUP, token } from '../helpers';

const app = createApp();
const customer = token('customer', 'customer-1');
const restaurant = token('restaurant', 'restaurant-1');

function post(path: string, bearer: string, body: object = {}) {
  return request(app).post(path).set('Authorization', `Bearer ${bearer}`).send(body);
}
const setStatus = (orderId: string, bearer: string, status: string) =>
  post(`/api/orders/${orderId}/status`, bearer, { status });

async function orderBody() {
  const { id } = await Restaurant.create({
    name: 'Test',
    location: { type: 'Point', coordinates: PICKUP },
  });
  return {
    restaurant_id: id,
    items: [
      { name: 'Thali', quantity: 2, price: 24900 },
      { name: 'Lassi', quantity: 1, price: 6000 },
    ],
    delivery_location: { lat: 18.53, lng: 73.87 },
  };
}

async function assignedOrder() {
  const rider = await createRider();
  const order = await createOrder();
  await assignmentService.dispatchOrder(order.id);
  return { orderId: order.id as string, riderId: rider.id as string, rider: token('rider', rider.id) };
}

const capacity = async (riderId: string) => (await Rider.findById(riderId))!.availableCapacityUnits;

describe('Order creation', () => {
  beforeEach(clearDatabase);

  it('computes the total and returns id, status and total', async () => {
    const created = await post('/api/orders', customer, await orderBody());
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: 'PLACED', total: 55800, payment_status: 'PENDING' });

    const fetched = await request(app)
      .get(`/api/orders/${created.body.id}`)
      .set('Authorization', `Bearer ${customer}`);
    expect(fetched.body).toEqual(created.body);
  });

  it('creates one order for 20 concurrent requests with the same Idempotency-Key', async () => {
    const body = await orderBody();
    const send = (bearer = customer, payload: object = body) =>
      post('/api/orders', bearer, payload).set('Idempotency-Key', 'key-1');

    const responses = await Promise.all(Array.from({ length: 20 }, () => send()));
    expect(responses.map((r) => r.status)).toEqual(Array(20).fill(201));
    expect(new Set(responses.map((r) => r.body.id)).size).toBe(1);
    expect(await Order.countDocuments()).toBe(1);

    const changed = await send(customer, { ...body, delivery_location: { lat: 18.6, lng: 73.9 } });
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    // Another customer's identical key is unrelated
    expect((await send(token('customer', 'customer-2'))).status).toBe(201);
    expect(await Order.countDocuments()).toBe(2);
  });

  it('rejects bad input, missing tokens and wrong roles with one error format', async () => {
    const body = await orderBody();
    const responses = await Promise.all([
      post('/api/orders', customer, { ...body, items: [] }),
      request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customer}`)
        .set('Content-Type', 'application/json')
        .send('{not json'),
      request(app).post('/api/orders').send(body),
      post('/api/orders', restaurant, body),
      post('/api/orders', customer, { ...body, restaurant_id: '0'.repeat(24) }),
    ]);
    expect(responses.map((r) => r.status)).toEqual([400, 400, 401, 403, 404]);
    for (const { body } of responses) {
      expect(body).toEqual({ error: { message: expect.any(String), code: expect.any(String) } });
    }
  });
});

describe('Order status', () => {
  beforeEach(clearDatabase);

  it('cannot be accepted without payment or skip a state', async () => {
    const order = await createOrder({ status: OrderStatus.PLACED });
    const accept = await setStatus(order.id, restaurant, 'ACCEPTED');
    expect(accept.status).toBe(409);
    expect(accept.body.error.code).toBe('PAYMENT_REQUIRED');
    expect((await setStatus(order.id, restaurant, 'READY')).status).toBe(409);
    expect((await Order.findById(order.id))!.status).toBe('PLACED');
  });

  it('queues dispatch once when marked READY', async () => {
    const order = await createOrder({ status: OrderStatus.ACCEPTED });
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => setStatus(order.id, restaurant, 'READY'))
    );
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
    expect(await OutboxEvent.countDocuments({ aggregateId: order.id })).toBe(1);
  });

  it('needs an assigned rider before pickup', async () => {
    const order = await createOrder();
    expect((await setStatus(order.id, token('admin', 'admin-1'), 'PICKED_UP')).status).toBe(409);
  });

  it('delivers an order and releases capacity once', async () => {
    const { orderId, riderId, rider } = await assignedOrder();
    expect(await capacity(riderId)).toBe(4);

    expect((await setStatus(orderId, rider, 'DELIVERED')).status).toBe(409);
    expect((await setStatus(orderId, rider, 'PICKED_UP')).status).toBe(200);
    expect(await capacity(riderId)).toBe(4);

    const results = await Promise.all(
      Array.from({ length: 5 }, () => setStatus(orderId, rider, 'DELIVERED'))
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
    expect(await capacity(riderId)).toBe(5);
    expect((await Assignment.findOne({ orderId }))!.status).toBe('COMPLETED');
  });

  it('follows the cancellation policy', async () => {
    const cancel = async (status: OrderStatus, bearer: string) =>
      (await setStatus((await createOrder({ status })).id, bearer, 'CANCELLED')).status;

    expect(await cancel(OrderStatus.PLACED, customer)).toBe(200);
    expect(await cancel(OrderStatus.ACCEPTED, customer)).toBe(200);
    expect(await cancel(OrderStatus.READY, customer)).toBe(409);
    expect(await cancel(OrderStatus.READY, restaurant)).toBe(200);
    expect(await cancel(OrderStatus.PICKED_UP, restaurant)).toBe(409);
    expect(await cancel(OrderStatus.DELIVERED, token('admin', 'admin-1'))).toBe(409);
  });

  it("blocks everyone from someone else's order", async () => {
    const { orderId, rider } = await assignedOrder();
    const view = async (bearer: string) =>
      (await request(app).get(`/api/orders/${orderId}`).set('Authorization', `Bearer ${bearer}`)).status;

    for (const owner of [customer, restaurant, rider]) expect(await view(owner)).toBe(200);
    for (const role of ['customer', 'restaurant', 'rider'] as const) {
      expect(await view(token(role, 'other'))).toBe(403);
      expect((await setStatus(orderId, token(role, 'other'), 'CANCELLED')).status).toBe(403);
    }
    expect((await setStatus(orderId, customer, 'READY')).status).toBe(403);
  });

  it('stays consistent when cancel races with dispatch', async () => {
    for (let i = 0; i < 10; i++) {
      await clearDatabase();
      const rider = await createRider();
      const order = await createOrder();
      const [, cancelled] = await Promise.all([
        assignmentService.dispatchOrder(order.id),
        setStatus(order.id, restaurant, 'CANCELLED'),
      ]);
      expect(cancelled.status).toBe(200);
      expect((await Order.findById(order.id))!.status).toBe(OrderStatus.CANCELLED);
      expect(await capacity(rider.id)).toBe(5);
    }
  });
});
