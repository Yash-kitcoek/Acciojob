import { createServer } from 'http';
import { AddressInfo } from 'net';
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { offerService } from '../../src/modules/dispatch/offer.service';
import { Order } from '../../src/modules/orders/order.model';
import { Rider } from '../../src/modules/riders/rider.model';
import { trackingHub } from '../../src/modules/tracking/tracking.hub';
import { TrackingSnapshot, trackingService } from '../../src/modules/tracking/tracking.service';
import { clearDatabase, createOrder, createRider, dispatchAndAccept, token, waitFor } from '../helpers';

const app = createApp();
const server = createServer(app);
const open: AbortController[] = [];

/** Opens a tracking stream and collects what it sends. */
async function track(id: string, bearer = token('customer', 'customer-1'), path = 'orders/:id/track') {
  const controller = new AbortController();
  open.push(controller);
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://localhost:${port}/api/${path.replace(':id', id)}`, {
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
    await waitFor(async () => trackingHub.clientCount(`order:${order.id}`) === 0);

    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${token('restaurant', 'restaurant-1')}`)
      .send({ status: 'READY' });
    const second = await track(order.id);
    await waitFor(async () => second.events.length === 1);
    expect(second.events[0].status).toBe('READY');
  });

  it('sends every change to all clients but not GPS noise', async () => {
    const rider = await createRider();
    const order = await createOrder();
    await dispatchAndAccept(order.id);
    const streams = await Promise.all([1, 2, 3].map(() => track(order.id)));
    await waitFor(async () => streams.every(({ events }) => events.length === 1));

    await ping(rider.id, { lat: 18.52043, lng: 73.8567 }); // about 3 metres
    await ping(rider.id, { lat: 18.55, lng: 73.8567 });
    await waitFor(async () => streams.every(({ events }) => last(events).rider?.lat === 18.55));
    for (const { events } of streams) expect(events).toHaveLength(2);
  });

  it('tells a rider about an offer at once, and that it is gone after accepting', async () => {
    const rider = await createRider();
    const stream = await track(rider.id, token('rider', rider.id), 'riders/:id/offers/stream');
    const events = stream.events as unknown as { offers: { offer_id: string; order_id: string }[] }[];
    await waitFor(async () => events.length === 1);
    expect(events[0]).toEqual({ offers: [] });

    const order = await createOrder();
    const { offer } = await offerService.dispatchOrder(order.id);
    await waitFor(async () => events.at(-1)!.offers[0]?.offer_id === offer!.id);
    expect((await Order.findById(order.id))!.assignedRiderId).toBeUndefined(); // telling is not assigning
    await offerService.acceptOffer(offer!.id, rider.id);
    await waitFor(async () => events.at(-1)!.offers.length === 0);

    const other = await track(rider.id, token('rider', 'someone-else'), 'riders/:id/offers/stream');
    expect(other.response.status).toBe(403);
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
    expect(trackingHub.clientCount(`order:${order.id}`)).toBe(0);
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
