import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { redis } from '../../src/config/redis';
import { OutboxEvent } from '../../src/events/outbox.model';
import { OutboxPublisher } from '../../src/events/outbox-publisher';
import { Offer } from '../../src/modules/dispatch/offer.model';
import { offerService } from '../../src/modules/dispatch/offer.service';
import { dispatchQueue } from '../../src/modules/dispatch/queue';
import { Rider } from '../../src/modules/riders/rider.model';
import { OutboxEventStatus } from '../../src/shared/types';
import { clearDatabase, createOrder, createRider, token, waitFor } from '../helpers';

const app = createApp();
const markReady = (orderId: string) =>
  request(app)
    .post(`/api/orders/${orderId}/status`)
    .set('Authorization', `Bearer ${token('restaurant', 'restaurant-1')}`)
    .send({ status: 'READY' });

/** ioredis does not fail while Redis is away: commands wait until it is back. */
describe('While Redis is down', () => {
  let publisher: OutboxPublisher;

  beforeEach(async () => {
    await clearDatabase();
    publisher = new OutboxPublisher();
  });
  afterEach(async () => {
    await publisher.stop();
    vi.restoreAllMocks();
  });

  it('keeps accepting orders, still expires offers, and dispatches when Redis returns', async () => {
    let redisReturns = () => {};
    const outage = new Promise<void>((resolve) => { redisReturns = resolve; });
    const add = vi.spyOn(dispatchQueue, 'add').mockImplementation(async () => {
      await outage;
      return {} as Awaited<ReturnType<typeof dispatchQueue.add>>;
    });
    await publisher.start();

    const order = await createOrder({ status: 'ACCEPTED' });
    expect((await markReady(order.id)).status).toBe(200);
    await waitFor(async () => add.mock.calls.length === 1);

    // Another order's offer runs out during the outage
    const rider = await createRider();
    const { offer } = await offerService.dispatchOrder((await createOrder()).id);
    await Offer.updateOne({ _id: offer!.id }, { expiresAt: new Date() });
    await waitFor(async () => (await Offer.findById(offer!.id))!.status === 'EXPIRED');
    expect((await Rider.findById(rider.id))!.availableCapacityUnits).toBe(5);

    await new Promise((resolve) => setTimeout(resolve, 2500)); // later ticks must not pile up
    expect(add).toHaveBeenCalledTimes(1);
    expect((await OutboxEvent.findOne({ aggregateId: order.id }))!.status).toBe('PENDING');

    redisReturns();
    await waitFor(async () => (await OutboxEvent.countDocuments({ status: OutboxEventStatus.PENDING })) === 0);
  });

  it('tries again when queueing fails with an error', async () => {
    const add = vi.spyOn(dispatchQueue, 'add').mockRejectedValueOnce(new Error('READONLY'));
    add.mockResolvedValue({} as Awaited<ReturnType<typeof dispatchQueue.add>>);
    const order = await createOrder({ status: 'ACCEPTED' });
    await markReady(order.id);
    await publisher.start();
    await waitFor(async () => (await OutboxEvent.findOne({ aggregateId: order.id }))!.status === 'PUBLISHED');
    expect(add).toHaveBeenCalledTimes(2);
  });

  it('reports not ready instead of hanging', async () => {
    vi.spyOn(redis, 'ping').mockReturnValue(new Promise(() => {}));
    const { status, body } = await request(app).get('/health/ready');
    expect([status, body.checks]).toEqual([503, { database: 'ok', redis: 'error' }]);
  });
});
