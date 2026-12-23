/**
 * Plays a rush hour over the public API: riders move, ping, accept and deliver while orders
 * arrive. Checks from the outside that no order gets two riders and no rider exceeds capacity.
 *
 *   BASE_URL=http://localhost:4000 PAYMENT_WEBHOOK_SECRET=... npm run simulate -- [orders] [riders] [seconds]
 *
 * The defaults are the brief's scenario: 300 orders and 100 riders in 2 minutes. Set SEED to get
 * the same movements and choices again; the timing of requests still varies. Orders start evenly over
 * the first 94% of the time, so the last ones can still be paid and made ready inside it. Orders left
 * undelivered are reported, then cancelled, so a run on a shared server leaves nothing waiting.
 */
import { execFileSync } from 'child_process';
import { createHmac, randomUUID } from 'crypto';
import os from 'os';
import { percentile } from '../src/shared/percentile';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:4000';
const SECRET = process.env.PAYMENT_WEBHOOK_SECRET;
const [ORDERS, RIDERS, SECONDS] = [300, 100, 120].map((d, i) => Number(process.argv[i + 2] ?? d));
const NEAR = { lat: 18.5204, lng: 73.8567 };
const CAPACITY = 2;
const IGNORE_RATE = 0.03; // offers a rider lets time out, so the next rider must get them

// The parts of the API's answers this script reads
interface Json {
  id: string;
  total: number;
  status: string;
  rider_id: string;
  availableCapacityUnits: number;
  all_time: Record<string, number>;
  now: Record<string, number>;
  last_24_hours: { ready_to_offer_ms: object };
  offers: { offer_id: string; order_id: string }[];
  riders: Actor[];
  restaurants: Actor[];
  customers: Actor[];
}
type Actor = { id: string; token: string };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Repeatable random numbers from 0 to 1 (mulberry32). */
let state = Number(process.env.SEED ?? 1);
const SEED = state;
function random(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const any = <T>(list: T[]) => list[Math.floor(random() * list.length)];

let requests = 0;
let offersSeen = 0;
const failures: Record<string, number> = {};
const fail = (what: string) => { failures[what] = (failures[what] ?? 0) + 1; };

async function call(
  method: string,
  path: string,
  token?: string,
  body?: object | string,
  headers = {}
): Promise<{ status: number; body: Partial<Json> }> {
  requests++;
  try {
    const response = await fetch(BASE_URL + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: `Bearer ${token}` }),
        ...headers,
      },
      signal: AbortSignal.timeout(20000),
      body: typeof body === 'object' ? JSON.stringify(body) : body,
    });
    const json = (await response.json()) as Json;
    const route = path.replace(/[0-9a-f]{24}/g, ':id');
    if (!response.ok && response.status !== 409) fail(`${response.status} ${method} ${route}`);
    return { status: response.status, body: json };
  } catch (error) {
    fail(`network ${(error as Error).message}`);
    return { status: 0, body: {} };
  }
}

const createdAt = new Map<string, number>();
const paidAt = new Map<string, number>();
const readyAt = new Map<string, number>();
const acceptedBy = new Map<string, string[]>();
const waits: number[] = [];
const deliveredIds = new Set<string>();
const deliveries: Promise<void>[] = [];
let ignored = 0;
let overCapacity = 0;
let running = true;

async function placeOrder(customer: Actor, restaurant: Actor): Promise<string | undefined> {
  const { body: order } = await call(
    'POST',
    '/api/orders',
    customer.token,
    {
      restaurant_id: restaurant.id,
      items: [{ name: 'Thali', quantity: 1, price: 24900 }],
      delivery_location: { lat: NEAR.lat + 0.01, lng: NEAR.lng + 0.01 },
    },
    { 'Idempotency-Key': randomUUID() }
  );
  if (!order.id) return undefined; // counted as a failure already
  createdAt.set(order.id, Date.now());
  const payment = JSON.stringify({
    id: randomUUID(),
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total },
  });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', SECRET!).update(`${t}.${payment}`).digest('hex');
  const settled = await call('POST', '/api/payments/webhook', undefined, payment, { 'X-Signature': `t=${t},v1=${v1}` });
  if (settled.status === 200) paidAt.set(order.id, Date.now());
  const ready = await call('POST', `/api/orders/${order.id}/status`, restaurant.token, { status: 'READY' });
  if (ready.status === 200) readyAt.set(order.id, Date.now());
  return order.id;
}

async function rideLoop(rider: Actor) {
  const position = { ...NEAR };
  const ignoredOffers = new Set<string>();
  let carrying = 0;
  
  const deliver = async (orderId: string) => {
    await sleep(3000 + random() * 3000);
    await call('POST', `/api/orders/${orderId}/status`, rider.token, { status: 'PICKED_UP' });
    await sleep(3000 + random() * 3000);
    // Before the request: the server frees the slot, and may fill it again, before its answer
    // arrives. The check that counts is slot_mismatches, which the server reads from its own data.
    carrying--;
    const done = await call('POST', `/api/orders/${orderId}/status`, rider.token, { status: 'DELIVERED' });
    if (done.status === 200) deliveredIds.add(orderId);
  };
  
  await sleep(random() * 1000);
  for (let tick = 0; running; tick++) {
    if (tick % 5 === 0) {
      position.lat += (random() - 0.5) * 0.002;
      position.lng += (random() - 0.5) * 0.002;
      await call('POST', `/api/riders/${rider.id}/location`, rider.token, position);
    }
    const { body } = await call('GET', `/api/riders/${rider.id}/offers`, rider.token);
    for (const { offer_id: offerId, order_id: orderId } of body.offers ?? []) {
      if (ignoredOffers.has(offerId)) continue;
      offersSeen++;
      if (random() < IGNORE_RATE) {
        ignoredOffers.add(offerId);
        ignored++;
        continue;
      }
      // Two taps on the button: only one may count
      const path = `/api/riders/${rider.id}/offers/${offerId}/accept`;
      const taps = await Promise.all([call('POST', path, rider.token), call('POST', path, rider.token)]);
      for (const { status } of taps) {
        if (status !== 200) continue;
        acceptedBy.set(orderId, [...(acceptedBy.get(orderId) ?? []), rider.id]);
        const since = readyAt.get(orderId); // missing for orders left over from another run
        if (since) waits.push(Date.now() - since);
        if (++carrying > CAPACITY) overCapacity++;
        deliveries.push(deliver(orderId));
      }
    }
    await sleep(1000);
  }
}

async function main() {
  if (!SECRET) throw new Error('PAYMENT_WEBHOOK_SECRET is not set');
  
  const { body: actors } = await call('POST', '/api/eval/actors', undefined, {
    riders: RIDERS,
    restaurants: 5,
    customers: 20,
    near: NEAR,
    rider_capacity: CAPACITY,
  });
  const startedAt = Date.now();
  const riding = (actors.riders as Actor[]).map(rideLoop);
  
  const placing: Promise<string | undefined>[] = [];
  const customers = new Map<string, Actor>();
  const restaurants = new Map<string, Actor>();
  for (let i = 0; i < ORDERS; i++) {
    // Against the clock, not a fixed pause, so that late timers do not add up
    await sleep(Math.max(0, startedAt + (i * SECONDS * 1000 * 0.94) / ORDERS - Date.now()));
    const customer = any(actors.customers as Actor[]);
    const restaurant = any(actors.restaurants as Actor[]);
    placing.push(
      placeOrder(customer, restaurant).then((id) => {
        if (id) {
          customers.set(id, customer);
          restaurants.set(id, restaurant);
        }
        return id;
      })
    );
  }
  await Promise.all(placing);
  
  // Long enough for an ignored offer to time out and be delivered by the next rider
  const deadline = Date.now() + 90000;
  const ownDelivered = () => [...customers.keys()].filter((id) => deliveredIds.has(id)).length;
  while (ownDelivered() < ORDERS && Date.now() < deadline) await sleep(250);
  const delivered = ownDelivered();
  running = false;
  await Promise.all(riding);
  await Promise.all(deliveries);
  // Orders nobody delivered: record where they stopped, then cancel those that still can be
  const undelivered: Record<string, number> = {};
  for (const [id, restaurant] of restaurants) {
    if (deliveredIds.has(id)) continue;
    const { body: { status = 'UNKNOWN' } } = await call('GET', `/api/orders/${id}`, restaurant.token);
    undelivered[status] = (undelivered[status] ?? 0) + 1;
    if (['PLACED', 'ACCEPTED', 'READY'].includes(status)) {
      await call('POST', `/api/orders/${id}/status`, restaurant.token, { status: 'CANCELLED' });
    }
  }
  // Public on the demo site; elsewhere the result says null. Metrics are cached for 5 seconds.
  await sleep(5500);
  const metrics = await fetch(`${BASE_URL}/api/demo/metrics`).then((r) => (r.ok ? r.json() : null), () => null);
  
  // Compare with what the server saved
  let mismatched = 0;
  await Promise.all(
    [...customers].filter(([id]) => deliveredIds.has(id)).map(async ([id, customer]) => {
      const { body } = await call('GET', `/api/orders/${id}`, customer.token);
      if (body.status !== 'DELIVERED' || body.rider_id !== acceptedBy.get(id)?.[0]) mismatched++;
    })
  );
  const slots = await Promise.all(
    (actors.riders as Actor[]).map(async (r) => (await call('GET', '/api/riders/me', r.token)).body.availableCapacityUnits)
  );
  
  /** How many orders reached this step inside the time window, and when the last one did. */
  const step = (times: Map<string, number>) => ({
    total: times.size,
    inWindow: [...times.values()].filter((t) => t - startedAt <= SECONDS * 1000).length,
    lastAtSeconds: times.size ? Number(((Math.max(...times.values()) - startedAt) / 1000).toFixed(1)) : null,
  });
  const failed = Object.values(failures).reduce((a, b) => a + b, 0);
  const result = {
    target: BASE_URL,
    at: new Date().toISOString(),
    simulator: { node: process.version, cpu: os.cpus()[0].model.trim(), cores: os.cpus().length, memoryGb: Math.round(os.totalmem() / 2 ** 30), seed: SEED },
    commit: execFileSync('git', ['describe', '--always', '--dirty'], { encoding: 'utf8' }).trim(), // of this script
    orders: ORDERS,
    windowSeconds: SECONDS,
    created: step(createdAt),
    paid: step(paidAt),
    ready: step(readyAt),
    ordersAccepted: acceptedBy.size,
    riders: RIDERS,
    totalSeconds: Math.round((Date.now() - startedAt) / 1000),
    delivered,
    notDelivered: ORDERS - delivered,
    undeliveredByStatus: undelivered, // cancelled afterwards where the status allows it
    offers: offersSeen,
    offersLeftToExpire: ignored,
    doubleAssignments: [...acceptedBy.values()].filter((riders) => riders.length > 1).length,
    capacityViolations: overCapacity,
    ordersNotMatchingServer: mismatched,
    slotsNotReleased: slots.filter((free) => free !== CAPACITY).length,
    serverChecks: metrics && (metrics as Json).all_time,
    serverNow: metrics && (metrics as Json).now, // after the run
    serverReadyToOfferMs: metrics && (metrics as Json).last_24_hours.ready_to_offer_ms, // 24 hours, all users
    requests,
    requestsPerSecond: Math.round((1000 * requests) / (Date.now() - startedAt)),
    errorRatePercent: Number(((100 * failed) / requests).toFixed(2)),
    readyToAcceptedMs: {
      average: waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : null,
      p50: percentile(waits, 50),
      p95: percentile(waits, 95),
      max: percentile(waits, 100),
    },
    unexpectedResponses: failures,
  };
  console.log(JSON.stringify(result, null, 2));
  
  const bad = result.doubleAssignments + overCapacity + mismatched + result.slotsNotReleased;
  process.exit(bad || delivered !== ORDERS || result.ready.inWindow !== ORDERS || Object.keys(failures).length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
