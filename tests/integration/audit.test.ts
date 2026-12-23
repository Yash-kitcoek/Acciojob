import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { DispatchAttempt } from '../../src/modules/dispatch/dispatch-attempt.model';
import { Offer } from '../../src/modules/dispatch/offer.model';
import { offerService } from '../../src/modules/dispatch/offer.service';
import { clearDatabase, createOrder, createRider, dispatchAndAccept, token } from '../helpers';

const app = createApp();
const at = (lng: number) => ({ type: 'Point', coordinates: [lng, 18.5204] });
const get = (path: string, bearer: string) =>
  request(app).get(path).set('Authorization', `Bearer ${bearer}`);

describe('Dispatch decisions', () => {
  beforeEach(clearDatabase);
  afterEach(() => { vi.restoreAllMocks(); });

  it('explains every rider nearer than the chosen one, then the next search', async () => {
    const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);
    const riders = {
      offline: await createRider({ location: at(73.8568), isOnline: false }),
      stale: await createRider({ location: at(73.857), lastPingAt: ago(90) }),
      full: await createRider({ location: at(73.8575), availableCapacityUnits: 0 }),
      chosen: await createRider({ location: at(73.858) }),
      farther: await createRider({ location: at(73.87) }),
    };
    const order = await createOrder({ readyAt: new Date() });
    await offerService.dispatchOrder(order.id);
    await Offer.updateMany({}, { expiresAt: new Date(Date.now() - 1) });
    await offerService.expireOverdueOffers();
    await offerService.dispatchOrder(order.id);

    const { body } = await get(`/api/orders/${order.id}/dispatch`, token('restaurant', 'restaurant-1'));
    const seen = body.decisions.map((d: { outcome: string; candidates: Record<string, string>[] }) => [
      d.outcome,
      ...d.candidates.map((c) => [c.rider_id, c.decision, c.reason]),
    ]);
    const skipped = [
      [riders.offline.id, 'SKIPPED', 'OFFLINE'],
      [riders.stale.id, 'SKIPPED', 'STALE_LOCATION'],
      [riders.full.id, 'SKIPPED', 'INSUFFICIENT_CAPACITY'],
    ];
    expect(seen).toEqual([
      ['OFFERED', ...skipped, [riders.chosen.id, 'OFFERED', 'NEAREST_ELIGIBLE']],
      ['OFFER_EXPIRED', [riders.chosen.id, 'SKIPPED', 'OFFER_EXPIRED']],
      ['OFFERED', ...skipped, [riders.chosen.id, 'SKIPPED', 'ALREADY_OFFERED'], [riders.farther.id, 'OFFERED', 'NEAREST_ELIGIBLE']],
    ]);
    expect(body.decisions[0].candidates[3].distance_meters).toBeGreaterThan(100);
    expect(JSON.stringify(body)).not.toMatch(/18\.52|coordinates/);
  });

  it('records searches that find nobody', async () => {
    const order = await createOrder();
    await offerService.dispatchOrder(order.id);
    const { body } = await get(`/api/orders/${order.id}/dispatch`, token('admin', 'a'));
    expect(body.decisions).toMatchObject([{ outcome: 'NO_CANDIDATES', radius_meters: 3000, candidates: [] }]);
  });

  it('still makes the offer when recording fails', async () => {
    vi.spyOn(DispatchAttempt, 'create').mockRejectedValue(new Error('disk full'));
    await createRider();
    const order = await createOrder();
    expect((await offerService.dispatchOrder(order.id)).offer).toBeDefined();
    expect(await Offer.countDocuments({ orderId: order.id })).toBe(1);
  });
});

describe('Operations metrics', () => {
  it('counts what is in the database', async () => {
    await clearDatabase();
    await createRider({ totalCapacityUnits: 1, availableCapacityUnits: 1 });
    await createRider({ isOnline: false });
    await dispatchAndAccept((await createOrder({ readyAt: new Date() })).id);
    const lonely = await createOrder({ readyAt: new Date() });
    await offerService.dispatchOrder(lonely.id);

    const { status, body } = await get('/api/ops/metrics', token('admin', 'a'));
    expect(status).toBe(200);
    expect(body).toMatchObject({
      orders: { READY: 2 },
      offers: { ACCEPTED: 1 },
      riders: { online: 1, at_capacity: 1 },
      orders_without_rider: 1,
      ready_to_offer_ms: { samples: 1, average: expect.any(Number), p95: expect.any(Number) },
      double_assignments: 0,
      capacity_violations: 0,
    });
  });
});
