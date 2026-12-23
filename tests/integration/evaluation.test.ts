import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { clearDatabase, signature } from '../helpers';

const app = createApp();
const seed = {
  riders: 10,
  restaurants: 2,
  customers: 5,
  near: { lat: 18.5204, lng: 73.8567 },
  rider_capacity: 2,
};

describe('POST /api/eval/actors', () => {
  beforeEach(clearDatabase);

  it('returns exactly the required shape and tokens that can place, pay for and ready an order', async () => {
    const { body, status } = await request(app).post('/api/eval/actors').send(seed);
    expect(status).toBe(201);
    expect(Object.keys(body)).toEqual(['riders', 'restaurants', 'customers']);
    expect([body.riders.length, body.restaurants.length, body.customers.length]).toEqual([10, 2, 5]);
    expect(body.riders[0]).toEqual({ id: expect.any(String), token: expect.any(String), capacity: 2 });
    expect(body.restaurants[0]).toEqual({ id: expect.any(String), token: expect.any(String) });
    expect(body.customers[0]).toEqual({ id: expect.any(String), token: expect.any(String) });

    const order = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${body.customers[0].token}`)
      .set('Idempotency-Key', 'k')
      .send({
        restaurant_id: body.restaurants[0].id,
        items: [{ name: 'Thali', quantity: 1, price: 24900 }],
        delivery_location: seed.near,
      });
    const payment = JSON.stringify({
      id: 'evt-1',
      type: 'payment.succeeded',
      data: { order_id: order.body.id, amount: order.body.total },
    });
    await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signature(payment))
      .send(payment);

    const ready = (bearer: string) =>
      request(app)
        .post(`/api/orders/${order.body.id}/status`)
        .set('Authorization', `Bearer ${bearer}`)
        .send({ status: 'READY' });
    expect((await ready(body.restaurants[1].token)).status).toBe(403);
    expect((await ready(body.restaurants[0].token)).body.status).toBe('READY');
  });

  it('rejects invalid counts and coordinates', async () => {
    const send = (overrides: object) =>
      request(app).post('/api/eval/actors').send({ ...seed, ...overrides });
    expect((await send({ riders: -1 })).status).toBe(400);
    expect((await send({ near: { lat: 100, lng: 0 } })).status).toBe(400);
  });
});
