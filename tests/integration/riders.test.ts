import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { OutboxEvent } from '../../src/events/outbox.model';
import { Assignment } from '../../src/modules/dispatch/assignment.model';
import { Offer } from '../../src/modules/dispatch/offer.model';
import { offerService } from '../../src/modules/dispatch/offer.service';
import { Order } from '../../src/modules/orders/order.model';
import { Rider } from '../../src/modules/riders/rider.model';
import { riderService } from '../../src/modules/riders/rider.service';
import { EventType, OfferStatus } from '../../src/shared/types';
import { clearDatabase, createOrder, createRider, PICKUP, token } from '../helpers';

const app = createApp();
const as = (riderId: string) => `Bearer ${token('rider', riderId)}`;
const get = (path: string, auth: string) => request(app).get(path).set('Authorization', auth);
const post = (path: string, auth: string, body: object = {}) =>
  request(app).post(path).set('Authorization', auth).send(body);

async function offered() {
  const rider = await createRider();
  const order = await createOrder();
  const { offer } = await offerService.dispatchOrder(order.id);
  return { riderId: rider.id as string, orderId: order.id as string, offerId: offer!.id as string };
}

describe('Rider offers', () => {
  beforeEach(clearDatabase);

  it('lists open offers in the required shape and accepts one', async () => {
    const { riderId, orderId, offerId } = await offered();
    const list = await get(`/api/riders/${riderId}/offers`, as(riderId));
    expect(list.body).toEqual({ offers: [{ offer_id: offerId, order_id: orderId }] });

    const path = `/api/riders/${riderId}/offers/${offerId}/accept`;
    const accepted = await post(path, as(riderId));
    expect(accepted.status).toBe(200);
    expect(accepted.body).toEqual({ offer_id: offerId, order_id: orderId, status: 'ACCEPTED' });
    expect(await Order.findById(orderId)).toMatchObject({
      status: 'READY',
      dispatchStatus: 'ASSIGNED',
      assignedRiderId: riderId,
    });

    expect((await get(`/api/riders/${riderId}/offers`, as(riderId))).body).toEqual({ offers: [] });
    expect((await post(path, as(riderId))).body.error.code).toBe('OFFER_NOT_PENDING');
  });

  it('shares one database read between riders who ask at the same time', async () => {
    const { riderId, offerId } = await offered();
    const other = (await createRider()).id;
    let reads = 0;
    mongoose.set('debug', (collection: string) => { if (collection === 'offers') reads++; });
    const lists = await Promise.all(
      Array.from({ length: 20 }, (_, i) => {
        const id = i % 2 ? riderId : other;
        return get(`/api/riders/${id}/offers`, as(id));
      })
    );
    mongoose.set('debug', false);
    expect(reads).toBe(1);
    lists.forEach(({ body }, i) =>
      expect(body.offers.map((o: { offer_id: string }) => o.offer_id)).toEqual(i % 2 ? [offerId] : []));
  });

  it('refuses a late accept even before the expiry job has run', async () => {
    const { riderId, orderId, offerId } = await offered();
    await Offer.updateOne({ _id: offerId }, { expiresAt: new Date() });

    expect((await get(`/api/riders/${riderId}/offers`, as(riderId))).body).toEqual({ offers: [] });
    const path = `/api/riders/${riderId}/offers/${offerId}/accept`;
    for (const expire of [false, true]) {
      if (expire) await offerService.expireOverdueOffers();
      const late = await post(path, as(riderId));
      expect([late.status, late.body.error.code]).toEqual([409, 'OFFER_EXPIRED']);
    }
    expect((await Order.findById(orderId))!.assignedRiderId).toBeUndefined();
    expect((await Rider.findById(riderId))!.availableCapacityUnits).toBe(5);
  });

  it('refuses an offer whose order was cancelled, and gives the slot back', async () => {
    const { riderId, orderId, offerId } = await offered();
    const cancelled = await post(
      `/api/orders/${orderId}/status`,
      `Bearer ${token('restaurant', 'restaurant-1')}`,
      { status: 'CANCELLED' }
    );
    expect(cancelled.status).toBe(200);
    const late = await post(`/api/riders/${riderId}/offers/${offerId}/accept`, as(riderId));
    expect(late.body.error.code).toBe('OFFER_NOT_PENDING');
    expect((await Rider.findById(riderId))!.availableCapacityUnits).toBe(5);
  });

  it('passes an offer to the next rider at once when its rider goes offline', async () => {
    const [first, second] = [await createRider(), await createRider({ location: { type: 'Point', coordinates: [73.86, 18.52] } })];
    const order = await createOrder();
    const { offer } = await offerService.dispatchOrder(order.id);
    expect(offer!.riderId).toBe(first.id);

    const off = await request(app).patch('/api/riders/me/availability').set('Authorization', as(first.id)).send({ isOnline: false });
    expect(off.body).toMatchObject({ status: 'OFFLINE', availableCapacityUnits: 5 });
    const late = await post(`/api/riders/${first.id}/offers/${offer!.id}/accept`, as(first.id));
    expect([late.status, late.body.error.code]).toEqual([409, 'OFFER_NOT_PENDING']);
    expect(await Assignment.countDocuments()).toBe(0);
    expect(await OutboxEvent.countDocuments({ aggregateId: order.id, eventType: EventType.RIDER_WENT_OFFLINE })).toBe(1);
    expect((await offerService.dispatchOrder(order.id)).offer!.riderId).toBe(second.id);
  });

  it('refuses a rider who has been silent for 60 seconds, frees the slot once and moves the order on', async () => {
    const rider = await createRider();
    const next = await createRider({ location: { type: 'Point', coordinates: [73.86, 18.52] } });
    const order = await createOrder();
    const { offer } = await offerService.dispatchOrder(order.id);
    await Rider.updateOne({ _id: rider.id }, { lastPingAt: new Date(Date.now() - 60000) });

    const path = `/api/riders/${rider.id}/offers/${offer!.id}/accept`;
    const taps = await Promise.all(Array.from({ length: 10 }, () => post(path, as(rider.id))));
    expect(taps.map((r) => r.status)).toEqual(Array(10).fill(409));
    expect(taps.filter((r) => r.body.error.code === 'RIDER_OFFLINE')).toHaveLength(1);
    expect(await Assignment.countDocuments()).toBe(0);
    expect((await Rider.findById(rider.id))!.availableCapacityUnits).toBe(5);
    expect(await OutboxEvent.countDocuments({ aggregateId: order.id, eventType: EventType.RIDER_WENT_OFFLINE })).toBe(1);
    expect((await offerService.dispatchOrder(order.id)).offer!.riderId).toBe(next.id);
  });

  it('refuses a rider who is switched off, even if their offer was somehow left open', async () => {
    const { riderId, orderId, offerId } = await offered();
    await Rider.updateOne({ _id: riderId }, { isOnline: false }); // not the way the app does it
    const answer = await post(`/api/riders/${riderId}/offers/${offerId}/accept`, as(riderId));
    expect([answer.status, answer.body.error?.code]).toEqual([409, 'RIDER_OFFLINE']);
    expect(await Assignment.countDocuments()).toBe(0);
    expect((await Rider.findById(riderId))!.availableCapacityUnits).toBe(5);
    expect(await OutboxEvent.countDocuments({ aggregateId: orderId, eventType: EventType.RIDER_WENT_OFFLINE })).toBe(1);
  });

  it("keeps riders out of each other's offers", async () => {
    const { riderId, offerId } = await offered();
    const other = (await createRider()).id;
    expect((await get(`/api/riders/${riderId}/offers`, as(other))).status).toBe(403);
    expect((await post(`/api/riders/${riderId}/offers/${offerId}/accept`, as(other))).status).toBe(403);
    // Using their own path does not help either
    expect((await post(`/api/riders/${other}/offers/${offerId}/accept`, as(other))).status).toBe(404);
    const customer = `Bearer ${token('customer', riderId)}`;
    expect((await get(`/api/riders/${riderId}/offers`, customer)).status).toBe(403);
  });
});

describe('Rider location', () => {
  beforeEach(clearDatabase);

  it('shows a silent rider as offline and offers again after a fresh ping', async () => {
    const rider = await createRider({ lastPingAt: new Date(Date.now() - 60000) });
    const order = await createOrder();
    const status = async () => (await get('/api/riders/me', as(rider.id))).body.status;

    expect(await status()).toBe('OFFLINE');
    expect((await offerService.dispatchOrder(order.id)).offer).toBeUndefined();
    await post(`/api/riders/${rider.id}/location`, as(rider.id), { lat: 18.5204, lng: 73.8567 });
    expect(await status()).toBe('ONLINE');
    expect((await offerService.dispatchOrder(order.id)).offer).toMatchObject({ riderId: rider.id });
  });

  describe('with a fixed clock', () => {
    const NOW = Date.now();
    const at = (ms: number) => vi.setSystemTime(NOW + ms);
    const ping = async (id: string, takenAt: number, lat = 18.5204) =>
      (await post(`/api/riders/${id}/location`, as(id), { lat, lng: 73.8567, timestamp: NOW + takenAt })).body.accepted;
    const eligible = async () => (await riderService.findNearbyEligibleRiders(PICKUP, 1, 3000, [])).length === 1;
    const latitude = async (id: string) => (await Rider.findById(id))!.location!.coordinates[1];

    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
    afterEach(() => { vi.useRealTimers(); });

    it('goes offline exactly 60 seconds after the last position', async () => {
      const { id } = await createRider({ lastPingAt: new Date(NOW) });
      for (const [ms, online] of [[59999, true], [60000, false], [60001, false]] as const) {
        at(ms);
        expect(await eligible()).toBe(online);
        expect((await get('/api/riders/me', as(id))).body.status).toBe(online ? 'ONLINE' : 'OFFLINE');
      }
    });

    it('does not bring a rider back with an old position, only with a fresh one', async () => {
      const { id } = await createRider({ lastPingAt: new Date(NOW), recordedAt: new Date(NOW) });
      at(61000);
      expect(await ping(id, -5000, 10)).toBe(false); // older than the stored one
      expect(await ping(id, 1000, 10)).toBe(false); // newer, but 60 seconds old
      expect(await latitude(id)).toBe(18.5204);
      expect(await eligible()).toBe(false);
      expect(await ping(id, 60500)).toBe(true);
      expect(await eligible()).toBe(true);
    });

    it('ignores a second position for the same moment, but confirms a repeated one', async () => {
      const { id } = await createRider({ lastPingAt: new Date(NOW - 20000) });
      expect(await ping(id, 5000)).toBe(true);
      at(10000);
      expect(await ping(id, 5000, 10)).toBe(false);
      expect(await ping(id, 5000)).toBe(true);
      const stored = await Rider.findById(id);
      expect(stored!.location!.coordinates[1]).toBe(18.5204);
      expect(stored!.lastPingAt!.getTime()).toBe(NOW); // the repeat did not count as a new sign of life
      expect(await ping(id, 5001, 11)).toBe(true);
      expect(await latitude(id)).toBe(11);
    });

    it('counts a delayed position from when it was taken, not from when it arrived', async () => {
      const { id } = await createRider({ lastPingAt: new Date(NOW - 90000) });
      expect(await ping(id, -50000)).toBe(true);
      expect(await eligible()).toBe(true);
      at(10000);
      expect(await eligible()).toBe(false);
    });

    it('lets a wrong phone clock neither extend presence nor lock the rider out', async () => {
      const { id } = await createRider();
      expect(await ping(id, 30001)).toBeUndefined(); // 400
      expect(await ping(id, 30000)).toBe(true);
      expect(await ping(id, 20000, 10)).toBe(false); // late packet
      at(59999);
      expect(await eligible()).toBe(true);
      at(60000);
      expect(await eligible()).toBe(false);
      // Set back by an hour: ignored until the clock is right again, or no timestamp is sent
      expect(await ping(id, 60000 - 3600000, 10)).toBe(false);
      expect(await ping(id, 60000)).toBe(true);
      expect(await eligible()).toBe(true);
    });
  });

  it('offers nothing to a rider who is switched on but never sent a position', async () => {
    const rider = await Rider.create({ name: 'New', phoneNumber: 'new-1' });
    const order = await createOrder({ restaurantLocation: { type: 'Point', coordinates: [0, 0] } });
    const on = await request(app).patch('/api/riders/me/availability').set('Authorization', as(rider.id)).send({ isOnline: true });
    expect(on.body.status).toBe('OFFLINE');
    const ping = (lat: number) => post(`/api/riders/${rider.id}/location`, as(rider.id), { lat, lng: 0 });

    expect((await offerService.dispatchOrder(order.id)).offer).toBeUndefined();
    expect((await ping(91)).status).toBe(400);
    expect((await offerService.dispatchOrder(order.id)).offer).toBeUndefined();
    expect((await ping(0.001)).body.accepted).toBe(true);
    expect((await offerService.dispatchOrder(order.id)).offer).toMatchObject({ riderId: rider.id });
  });

  it('keeps slots right when pings and dispatch hit one rider together', async () => {
    const rider = await createRider();
    const orders = await Promise.all(Array.from({ length: 8 }, () => createOrder()));
    await Promise.all([
      ...orders.map((o) => offerService.dispatchOrder(o.id)),
      ...Array.from({ length: 20 }, () => post(`/api/riders/${rider.id}/location`, as(rider.id), { lat: 18.5204, lng: 73.8567 })),
    ]);
    const open = await Offer.countDocuments({ status: OfferStatus.PENDING });
    expect(open).toBeGreaterThan(0);
    expect((await Rider.findById(rider.id))!.availableCapacityUnits).toBe(5 - open);
  });

  it('validates pings, allows only the rider, and ignores out-of-order ones', async () => {
    const rider = await createRider({ lastPingAt: new Date(Date.now() - 10000) });
    const ping = (body: object, auth = as(rider.id)) =>
      post(`/api/riders/${rider.id}/location`, auth, body);
    const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

    for (const invalid of [{ lat: 91, lng: 73 }, { lat: 18, lng: 181 }, { lat: 18 }, { lng: 73 }]) {
      expect((await ping(invalid)).status).toBe(400);
    }
    expect((await ping({ lat: 18, lng: 73, timestamp: 'yesterday' })).status).toBe(400);
    expect((await ping({ lat: 18, lng: 73, timestamp: at(60000) })).status).toBe(400);
    expect((await ping({ lat: 18, lng: 73 }, as('other'))).status).toBe(403);

    expect((await ping({ lat: 18.6, lng: 73.9, timestamp: at(0) })).body.accepted).toBe(true);
    expect((await ping({ lat: 10, lng: 70, timestamp: at(-5000) })).body.accepted).toBe(false);
    // Unix seconds work too
    const old = Math.floor(Date.now() / 1000) - 60;
    expect((await ping({ lat: 10, lng: 70, timestamp: old })).body.accepted).toBe(false);
    expect([...(await Rider.findById(rider.id))!.location!.coordinates]).toEqual([73.9, 18.6]);
    // Without a timestamp the server's time counts
    expect((await ping({ lat: 18.7, lng: 73.8 })).body.accepted).toBe(true);
  });
});
