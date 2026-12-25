import { readFileSync } from 'fs';
import path from 'path';
import { createContext, Script } from 'vm';
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { Offer } from '../../src/modules/dispatch/offer.model';
import { readDelayReasons } from '../../src/modules/ops/ops.service';
import { OfferStatus } from '../../src/shared/types';
import { clearDatabase, createOrder, createRider, token } from '../helpers';

const app = createApp();
const ago = (minutes: number) => new Date(Date.now() - minutes * 60000);
const counts = async () => {
  const { delay_reasons: reasons, unfinished_orders: checked } = await readDelayReasons();
  return { checked, ...Object.fromEntries(reasons.filter((r) => r.count > 0).map((r) => [r.reason, r.count])) };
};

describe('Delay reasons for operations', () => {
  beforeEach(clearDatabase);

  it('counts every unfinished order once, by what is recorded about it', async () => {
    const fresh = await createRider();
    const silent = await createRider({ lastPingAt: ago(5) });
    await createOrder({ status: 'PLACED' });
    await createOrder({ status: 'ACCEPTED', acceptedAt: ago(45) });
    await createOrder({ status: 'ACCEPTED', acceptedAt: ago(30) });
    await createOrder({ status: 'ACCEPTED' }); // no time recorded
    await createOrder({ status: 'PICKED_UP', assignedRiderId: '0'.repeat(24) }); // the rider is gone
    await createOrder({ readyAt: ago(3), dispatchStatus: 'NO_RIDER_AVAILABLE' });
    const ignored = await createOrder({ readyAt: ago(3), dispatchStatus: 'QUEUED' });
    for (const riderId of ['a', 'b', 'c']) { // three expired offers are still one order
      await Offer.create({ orderId: ignored.id, riderId, reservedUnits: 1, expiresAt: ago(1), status: OfferStatus.EXPIRED });
    }
    await createOrder({ status: 'PICKED_UP', assignedRiderId: silent.id });
    // Not delayed
    await createOrder({ status: 'PICKED_UP', assignedRiderId: fresh.id });
    await createOrder({ status: 'ACCEPTED', acceptedAt: ago(2) });
    await createOrder({ status: 'DELIVERED' });
    await createOrder({ status: 'CANCELLED' });

    expect(await counts()).toEqual({
      checked: 10,
      AWAITING_PAYMENT: 1,
      RESTAURANT_PREPARATION_DELAY: 2,
      RIDER_SEARCH_DELAY: 1,
      RIDER_OFFER_EXPIRED: 1,
      LOCATION_STALE: 1,
      UNKNOWN_OR_INSUFFICIENT_DATA: 2,
    });
  });

  it('looks at the last 24 hours only, and lists every reason with 0 when nothing is late', async () => {
    await createOrder({ status: 'ACCEPTED', acceptedAt: ago(25 * 60), createdAt: ago(25 * 60) });
    const { delay_reasons: reasons, unfinished_orders: checked } = await readDelayReasons();
    expect([checked, reasons.map((r) => r.count)]).toEqual([0, [0, 0, 0, 0, 0, 0]]);
    expect(reasons.map((r) => r.reason)).toContain('UNKNOWN_OR_INSUFFICIENT_DATA');
  });

  it('is part of the metrics for admins only, without ids', async () => {
    const order = await createOrder({ status: 'PLACED' });
    const get = (bearer?: string) => {
      const call = request(app).get('/api/ops/metrics');
      return bearer ? call.set('Authorization', `Bearer ${bearer}`) : call;
    };
    expect((await get()).status).toBe(401);
    for (const role of ['customer', 'restaurant', 'rider'] as const) {
      expect((await get(token(role, 'x'))).status).toBe(403);
    }
    const { body } = await get(token('admin', 'a'));
    expect(body.last_24_hours.delay_reasons[0]).toEqual({ reason: 'AWAITING_PAYMENT', count: 1 });
    expect(JSON.stringify(body)).not.toMatch(new RegExp(`${order.id}|customer-1|restaurant-1`));
  });
});

/** Runs public/ops.js against a page made of plain objects and returns what it wrote. */
async function render(delays: { reason: string; count: number }[], unfinished: number) {
  interface Element { textContent: string; children: Element[]; append(...c: Element[]): void; replaceChildren(...c: Element[]): void }
  const element = (): Element => ({
    textContent: '',
    children: [],
    append(...c) { this.children.push(...c); },
    replaceChildren(...c) { this.children = c; },
  });
  const page: Record<string, Element> = {};
  const metrics = {
    generated_at: '2026-12-24T06:00:00Z',
    last_24_hours: { orders: {}, offers: {}, ready_to_offer_ms: {}, delay_reasons: delays, unfinished_orders: unfinished },
    now: {},
    all_time: {},
  };
  const context = createContext({
    document: { getElementById: (id: string) => (page[id] ??= element()), createElement: element },
    fetch: async () => ({ ok: true, json: async () => metrics }),
    setInterval: () => 0,
  });
  new Script(readFileSync(path.join(__dirname, '../../public/ops.js'), 'utf8')).runInContext(context);
  await new Promise((resolve) => setTimeout(resolve, 20));
  return {
    rows: page.delays.children.map((row) => row.children.map((cell) => cell.textContent)),
    note: page['delays-note'].textContent,
  };
}

describe('Delay reasons on the operations page', () => {
  it('shows the numbers of the API with their share', async () => {
    const page = await render([
      { reason: 'RIDER_SEARCH_DELAY', count: 37 },
      { reason: 'LOCATION_STALE', count: 13 },
      { reason: 'UNKNOWN_OR_INSUFFICIENT_DATA', count: 0 },
      { reason: 'SOMETHING_NEW', count: 0 },
    ], 81);
    expect(page.rows).toEqual([
      ['No free rider found', '37 (74%)'],
      ['Rider location is old', '13 (26%)'],
      ['Unknown / insufficient data', '0 (0%)'],
      ['SOMETHING_NEW', '0 (0%)'],
    ]);
    expect(page.note).toMatch(/^50 of 81 unfinished orders from the last 24 hours are delayed\. At most the newest 2,000 are checked\. Updated \d\d:\d\d:\d\d\.$/);
  });

  it('says so when nothing is delayed', async () => {
    const page = await render([{ reason: 'UNKNOWN_OR_INSUFFICIENT_DATA', count: 0 }], 4);
    expect(page.rows).toEqual([['Unknown / insufficient data', '0 (0%)']]);
    expect(page.note).toContain('No delayed orders among 4 unfinished ones');
  });
});
