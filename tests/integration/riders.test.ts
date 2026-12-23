import { describe, it, expect, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { Offer } from '../../src/modules/dispatch/offer.model';
import { offerService } from '../../src/modules/dispatch/offer.service';
import { Order } from '../../src/modules/orders/order.model';
import { Rider } from '../../src/modules/riders/rider.model';
import { clearDatabase, createOrder, createRider, token } from '../helpers';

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

  it('validates pings, allows only the rider, and ignores out-of-order ones', async () => {
    const rider = await createRider({ lastPingAt: new Date(Date.now() - 10000) });
    const ping = (body: object, auth = as(rider.id)) =>
      post(`/api/riders/${rider.id}/location`, auth, body);
    const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

    expect((await ping({ lat: 91, lng: 73 })).status).toBe(400);
    expect((await ping({ lat: 18, lng: 73, timestamp: 'yesterday' })).status).toBe(400);
    expect((await ping({ lat: 18, lng: 73, timestamp: at(60000) })).status).toBe(400);
    expect((await ping({ lat: 18, lng: 73 }, as('other'))).status).toBe(403);

    expect((await ping({ lat: 18.6, lng: 73.9, timestamp: at(0) })).body.accepted).toBe(true);
    expect((await ping({ lat: 10, lng: 70, timestamp: at(-5000) })).body.accepted).toBe(false);
    // Unix seconds work too
    const old = Math.floor(Date.now() / 1000) - 60;
    expect((await ping({ lat: 10, lng: 70, timestamp: old })).body.accepted).toBe(false);
    expect([...(await Rider.findById(rider.id))!.location.coordinates]).toEqual([73.9, 18.6]);
  });
});
