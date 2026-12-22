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
    expect(race.body.sameOrder).toMatchObject({ assignments: 1, capacityAfter: 9 });
    expect(race.body.lastSlot).toMatchObject({ assignments: 1, capacityAfter: 1 });
    expect(await Rider.countDocuments()).toBe(riders);
  });

  it('refuses the race test to anyone but a demo customer', async () => {
    const race = await request(app)
      .post('/api/demo/race')
      .set('Authorization', `Bearer ${token('customer', 'customer-1')}`);
    expect(race.status).toBe(403);
  });
});
