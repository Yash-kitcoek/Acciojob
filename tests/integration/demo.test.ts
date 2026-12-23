import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { redis } from '../../src/config/redis';
import { Order } from '../../src/modules/orders/order.model';
import { Rider } from '../../src/modules/riders/rider.model';
import { clearDatabase, createOrder, createRider, token } from '../helpers';

const app = createApp();

describe('Demo mode', () => {
  beforeAll(async () => {
    await clearDatabase();
    await redis.del('demo:city:0', 'demo:city:1');
  });

  it('gives each visitor a separate city and leaves other data alone', async () => {
    const realRider = await createRider();
    const realOrder = await createOrder();

    const first = await request(app).post('/api/demo/session');
    const second = await request(app).post('/api/demo/session');

    expect(first.status).toBe(201);
    expect(first.body.riders).toHaveLength(5);
    expect(second.body.city).not.toBe(first.body.city);
    expect(await Rider.findById(first.body.riders[0].riderId)).not.toBeNull();
    expect(await Rider.findById(realRider.id)).not.toBeNull();
    expect(await Order.findById(realOrder.id)).not.toBeNull();

    const riders = await Rider.countDocuments();
    const race = await request(app)
      .post('/api/demo/race')
      .set('Authorization', `Bearer ${first.body.customerToken}`);
    expect(race.body.sameOrder).toMatchObject({ offers: 1, capacityAfter: 9 });
    expect(race.body.lastSlot).toMatchObject({ offers: 1, capacityAfter: 0 });
    expect(await Rider.countDocuments()).toBe(riders);
  });

  it('signs payments the real webhook accepts, only for the visitor\'s own order', async () => {
    const { body: session } = await request(app).post('/api/demo/session');
    const post = (path: string, body: object) =>
      request(app)
        .post(path)
        .set('Authorization', `Bearer ${session.customerToken}`)
        .set('Idempotency-Key', 'k')
        .send(body);
    const order = await post('/api/orders', {
      restaurant_id: session.restaurantId,
      items: [{ name: 'Thali', quantity: 1, price: 24900 }],
      delivery_location: { lat: 18.5, lng: 73.8 },
    });
    const payment = await post('/api/demo/payment', { order_id: order.body.id });
    const paid = await request(app)
      .post('/api/payments/webhook')
      .set('X-Signature', payment.body.signature)
      .set('Content-Type', 'application/json')
      .send(payment.body.body);
    expect(paid.status).toBe(200);
    expect((await post('/api/demo/payment', { order_id: (await createOrder()).id })).status).toBe(404);
  });

  it('refuses the race test to anyone but a demo customer', async () => {
    const race = await request(app)
      .post('/api/demo/race')
      .set('Authorization', `Bearer ${token('customer', 'customer-1')}`);
    expect(race.status).toBe(403);
  });
});
