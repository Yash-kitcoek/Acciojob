import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { DispatchAttempt } from '../../src/modules/dispatch/dispatch-attempt.model';
import { Offer } from '../../src/modules/dispatch/offer.model';
import { offerService } from '../../src/modules/dispatch/offer.service';
import { readSlotLedger } from '../../src/modules/ops/ops.service';
import { Order } from '../../src/modules/orders/order.model';
import { Rider } from '../../src/modules/riders/rider.model';
import { percentile } from '../../src/shared/percentile';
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

    // Three days old, so only the all-time checks may see any of it
    const old = new Date(Date.now() - 3 * 24 * 3600 * 1000);
    await DispatchAttempt.create({
      orderId: 'old', attemptNo: 1, outcome: 'OFFERED', waitedMs: 99999, createdAt: old,
      candidates: [{ riderId: 'r', decision: 'SKIPPED', reason: 'RESERVATION_CONFLICT' }],
    });
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60000);
    await Order.updateOne({ _id: lonely.id }, { readyAt: minutesAgo(5) });
    await createOrder({ dispatchStatus: 'NO_RIDER_AVAILABLE', readyAt: minutesAgo(90) });
    await createOrder({ dispatchStatus: 'OFFER_PENDING', readyAt: minutesAgo(30) }); // a rider is deciding
    await createOrder({ status: 'CANCELLED', dispatchStatus: 'NO_RIDER_AVAILABLE' }); // waits for nobody

    const { status, body } = await get('/api/ops/metrics', token('admin', 'a'));
    expect(status).toBe(200);
    expect(body).toMatchObject({
      last_24_hours: {
        orders: { READY: 4, CANCELLED: 1 },
        offers: { ACCEPTED: 1 },
        reservation_conflicts: 0,
        ready_to_offer_ms: { samples: 1, p50: expect.any(Number), p95: expect.any(Number) },
      },
      now: { riders_online: 1, riders_at_capacity: 1, orders_searching: 1, orders_search_stopped: 1, offers_overdue: 0, slots_reserved: 1 },
      all_time: { double_assignments: 0, capacity_violations: 0, slot_mismatches: 0, outbox_failed: 0 },
    });
    expect(body.last_24_hours.ready_to_offer_ms.p95).toBeLessThan(99999);
    expect(Math.round(body.now.oldest_waiting_ms / 60000)).toBe(5);
  });

  it('finds slots that leaked or were given back twice', async () => {
    await clearDatabase();
    await createRider({ availableCapacityUnits: 3 }); // two slots missing for no reason
    await createRider();
    await offerService.dispatchOrder((await createOrder()).id);
    expect(await readSlotLedger()).toEqual({ reserved: 1, mismatched_riders: 1, reservations_without_rider: 0 });
    await Rider.updateMany({}, { availableCapacityUnits: 5 }); // the open offer's slot is given away
    expect(await readSlotLedger()).toEqual({ reserved: 1, mismatched_riders: 1, reservations_without_rider: 0 });
    await Rider.updateOne({ _id: (await Offer.findOne())!.riderId }, { availableCapacityUnits: 4 });
    expect((await readSlotLedger()).mismatched_riders).toBe(0);
    await Rider.deleteMany({}); // the offer now holds a slot of nobody
    expect(await readSlotLedger()).toEqual({ reserved: 1, mismatched_riders: 0, reservations_without_rider: 1 });
  });

  it('uses nearest-rank percentiles', () => {
    const oneTo = (n: number) => Array.from({ length: n }, (_, i) => n - i);
    expect([percentile(oneTo(20), 95), percentile(oneTo(100), 95), percentile([7], 95)]).toEqual([19, 95, 7]);
    expect([percentile([3, 1, 2], 50), percentile([], 95)]).toEqual([2, null]);
  });
});
