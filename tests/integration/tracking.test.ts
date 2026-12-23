import { createServer } from 'http';
import { AddressInfo } from 'net';
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { Rider } from '../../src/modules/riders/rider.model';
import { trackingHub } from '../../src/modules/tracking/tracking.hub';
import { TrackingSnapshot, trackingService } from '../../src/modules/tracking/tracking.service';
import { clearDatabase, createOrder, createRider, dispatchAndAccept, token, waitFor } from '../helpers';

const app = createApp();
const server = createServer(app);
const open: AbortController[] = [];

/** Opens a tracking stream and collects what it sends. */
async function track(orderId: string, bearer = token('customer', 'customer-1')) {
  const controller = new AbortController();
  open.push(controller);
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://localhost:${port}/api/orders/${orderId}/track`, {
    headers: { Authorization: `Bearer ${bearer}` },
    signal: controller.signal,
  });
  const events: TrackingSnapshot[] = [];
  const stream = { response, events, raw: '', close: () => controller.abort() };
  (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of response.body!) {
      stream.raw += decoder.decode(chunk);
      events.splice(0, events.length, ...[...stream.raw.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1])));
    }
  })().catch(() => {});
  return stream;
}

const last = (events: TrackingSnapshot[]) => events[events.length - 1];

function ping(riderId: string, body: object) {
  return request(app)
    .post(`/api/riders/${riderId}/location`)
    .set('Authorization', `Bearer ${token('rider', riderId)}`)
    .send(body);
}

describe('GET /api/orders/:id/track', () => {
  beforeAll(async () => {
    trackingHub.heartbeatMs = 100;
    await new Promise<void>((resolve) => server.listen(0, resolve));
  });
  beforeEach(clearDatabase);
  afterEach(() => open.splice(0).forEach((controller) => controller.abort()));
  afterAll(async () => {
    await trackingHub.close();
    server.close();
  });

  it('sends the current state, then assignment, movement and status changes', async () => {
    const rider = await createRider();
    const order = await createOrder();
    const { response, events } = await track(order.id);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    await waitFor(async () => events.length === 1);
    expect(events[0]).toEqual({
      order_id: order.id,
      status: 'READY',
      dispatch_status: 'NOT_QUEUED',
      rider: null,
      eta_minutes: null,
    });

    await dispatchAndAccept(order.id);
    await waitFor(async () => last(events).dispatch_status === 'ASSIGNED');

    await ping(rider.id, { lat: 18.6, lng: 73.9 });
    await waitFor(async () => last(events).rider?.lat === 18.6);
    const far = last(events).eta_minutes;
    await ping(rider.id, { lat: 18.525, lng: 73.86 });
    await waitFor(async () => last(events).rider?.lat === 18.525);
    expect(last(events).eta_minutes).toBeLessThan(far!);

    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${token('rider', rider.id)}`)
      .send({ status: 'PICKED_UP' });
    await waitFor(async () => last(events).status === 'PICKED_UP');
  });

  it('gives a reconnecting client the latest state and forgets the old connection', async () => {
    const order = await createOrder({ status: 'ACCEPTED' });
    const first = await track(order.id);
    await waitFor(async () => first.events.length === 1);
    first.close();
    await waitFor(async () => trackingHub.clientCount(order.id) === 0);

    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${token('restaurant', 'restaurant-1')}`)
      .send({ status: 'READY' });
    const second = await track(order.id);
    await waitFor(async () => second.events.length === 1);
    expect(second.events[0].status).toBe('READY');
  });

  it('keeps quiet connections open with heartbeats', async () => {
    const stream = await track((await createOrder()).id);
    await waitFor(async () => stream.raw.includes(': heartbeat'));
  });

  it('refuses other customers, missing tokens and unknown orders', async () => {
    const order = await createOrder();
    expect((await track(order.id, token('customer', 'someone-else'))).response.status).toBe(403);
    expect((await track(order.id, 'nonsense')).response.status).toBe(401);
    expect((await track('0'.repeat(24))).response.status).toBe(404);
    expect(trackingHub.clientCount(order.id)).toBe(0);
  });

  it('marks an old position as stale and gives no ETA for it', async () => {
    const rider = await createRider();
    const order = await createOrder();
    await dispatchAndAccept(order.id);
    await Rider.updateOne({ _id: rider.id }, { lastPingAt: new Date(Date.now() - 61000) });
    expect(await trackingService.getSnapshot(order.id)).toMatchObject({
      rider: { is_stale: true },
      eta_minutes: null,
    });
  });

  it('calculates ETA from distance, buffer and minimum', () => {
    // 0.1 degrees of latitude is 11.12 km: 34 minutes at 20 km/h, plus 3 buffer
    expect(trackingService.calculateETA([[73.85, 18.5], [73.85, 18.6]])).toBe(37);
    // There and back is twice as far
    expect(trackingService.calculateETA([[73.85, 18.5], [73.85, 18.6], [73.85, 18.5]])).toBe(70);
    expect(trackingService.calculateETA([[73.85, 18.5], [73.85, 18.5]])).toBe(5);
  });
});
