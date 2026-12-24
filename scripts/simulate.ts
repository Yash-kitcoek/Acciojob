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
 * OUT=file.json also saves the result.
 */
import { execFileSync } from 'child_process';
import { createHmac, randomUUID } from 'crypto';
import { writeFileSync } from 'fs';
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
  commit: string;
  decisions: { outcome: string; waited_ms: number | null; candidates: { reason: string }[] }[];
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

const RUN_ID = randomUUID();
let requests = 0;
let timeouts = 0;
const latencies: Record<string, number[]> = {}; // per route, of every answered request
let offersSeen = 0;
const failures: Record<string, number> = {};
const fail = (what: string) => { failures[what] = (failures[what] ?? 0) + 1; };

async function call(
  method: string,
  path: string,
  token?: string,
  body?: object | string,
  headers = {},
  expected: number[] = [] // refusals that are part of the plan; anything else counts as a failure
): Promise<{ status: number; body: Partial<Json> }> {
  requests++;
  const route = `${method} ${path.replace(/[0-9a-f]{24}/g, ':id')}`;
  const sentAt = performance.now();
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
    (latencies[route] ??= []).push(Math.round(performance.now() - sentAt));
    if (!response.ok && !expected.includes(response.status)) fail(`${response.status} ${route}`);
    return { status: response.status, body: json };
  } catch (error) {
    if ((error as Error).name === 'TimeoutError') timeouts++;
    fail(`network ${(error as Error).message}`);
    return { status: 0, body: {} };
  }
}

const createdAt = new Map<string, number>();
const paidAt = new Map<string, number>();
const readyAt = new Map<string, number>();
const acceptedBy = new Map<string, string[]>();
const acceptedAt = new Map<string, number>();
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
      const tap = () => call('POST', path, rider.token, undefined, {}, [409]);
      const taps = await Promise.all([tap(), tap()]);
      for (const { status } of taps) {
        if (status !== 200) continue;
        acceptedBy.set(orderId, [...(acceptedBy.get(orderId) ?? []), rider.id]);
        acceptedAt.set(orderId, Date.now());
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
  const { body: server } = await call('GET', '/health/live');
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
  running = false;
  await Promise.all(riding);
  await Promise.all(deliveries);
  // Only now is every request finished, so nothing below can still change
  const underLoad = Object.fromEntries(Object.entries(latencies).map(([route, ms]) => [route, [...ms]]));
  const totalSeconds = Math.round((Date.now() - startedAt) / 1000);
  const delivered = ownDelivered();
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
  // The server's own time from ready to first offer, for the orders of this run only
  const offerWaits: number[] = [];
  const outcomes: Record<string, number> = {};
  let batchedOffers = 0;
  await Promise.all(
    [...restaurants].map(async ([id, restaurant]) => {
      const { body } = await call('GET', `/api/orders/${id}/dispatch`, restaurant.token);
      const first = body.decisions?.find((d) => d.waited_ms !== null);
      if (first) offerWaits.push(first.waited_ms!);
      for (const { outcome } of body.decisions ?? []) outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
      batchedOffers += (body.decisions ?? []).filter((d) => d.candidates.some((c) => c.reason === 'SAME_ROUTE')).length;
    })
  );
  const slots = await Promise.all(
    (actors.riders as Actor[]).map(async (r) => (await call('GET', '/api/riders/me', r.token)).body.availableCapacityUnits)
  );
  
  // Otherwise these riders would get the offers of the next run for another 60 seconds
  await Promise.all((actors.riders as Actor[]).map((r) => call('PATCH', '/api/riders/me/availability', r.token, { isOnline: false })));
  
  /** How many orders reached this step inside the time window, and when the last one did. */
  const step = (times: Map<string, number>) => ({
    total: times.size,
    inWindow: [...times.values()].filter((t) => t - startedAt <= SECONDS * 1000).length,
    lastAtSeconds: times.size ? Number(((Math.max(...times.values()) - startedAt) / 1000).toFixed(1)) : null,
  });
  const times = (ms: number[]) => ({
    samples: ms.length,
    average: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null,
    p50: percentile(ms, 50),
    p95: percentile(ms, 95),
    max: percentile(ms, 100),
  });
  const own = [...customers.keys()];
  // An accept can be answered before the restaurant hears that the order is ready
  const acceptWaits = own
    .filter((id) => readyAt.has(id) && acceptedAt.has(id))
    .map((id) => Math.max(0, acceptedAt.get(id)! - readyAt.get(id)!));
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const failed = Object.values(failures).reduce((a, b) => a + b, 0);
  const result = {
    runId: RUN_ID,
    target: BASE_URL,
    at: new Date().toISOString(),
    simulator: { node: process.version, cpu: os.cpus()[0].model.trim(), cores: os.cpus().length, memoryGb: Math.round(os.totalmem() / 2 ** 30), seed: SEED },
    commit: { simulator: git('rev-parse', '--short', 'HEAD'), dirty: git('status', '--porcelain') !== '', server: server.commit ?? null },
    orders: ORDERS,
    windowSeconds: SECONDS,
    created: step(createdAt),
    paid: step(paidAt),
    ready: step(readyAt),
    ordersAcceptedByRider: own.filter((id) => acceptedBy.has(id)).length,
    ordersOfOthersAccepted: [...acceptedBy.keys()].filter((id) => !customers.has(id)).length, // left over from other runs
    riders: RIDERS,
    totalSeconds, // until the last delivery, not the arrival window
    delivered,
    deliveredButAnswerLost: undelivered.DELIVERED ?? 0,
    notDelivered: ORDERS - delivered,
    undeliveredByStatus: undelivered, // cancelled afterwards where the status allows it
    ordersStillWaiting: undelivered.READY ?? 0,
    dispatchOutcomes: outcomes, // recorded by the server for the orders of this run
    offers: offersSeen,
    offersLeftToExpire: ignored,
    batchedOffers, // of a second order on the same route
    doubleAssignments: [...acceptedBy.values()].filter((riders) => riders.length > 1).length,
    capacityViolations: overCapacity,
    ordersNotMatchingServer: mismatched,
    slotsNotReleased: slots.filter((free) => free !== CAPACITY).length,
    // About the whole server, including everyone else's orders
    wholeServer: metrics && { allTime: (metrics as Json).all_time, afterRun: (metrics as Json).now },
    requests,
    requestsPerSecond: Math.round((1000 * requests) / (Date.now() - startedAt)),
    timeouts, // no answer within 20 seconds
    errorRatePercent: Number(((100 * failed) / requests).toFixed(2)),
    readyToFirstOfferMs: times(offerWaits), // measured by the server
    readyToAcceptedMs: times(acceptWaits), // measured here; riders ask once a second
    // Until the last delivery, before this script's own checks; requests without an answer are not included
    latencyMs: {
      all: times(Object.values(underLoad).flat()),
      byRoute: Object.fromEntries(Object.entries(underLoad).map(([route, ms]) => [route, times(ms)])),
    },
    unexpectedResponses: failures,
  };
  const json = JSON.stringify(result, null, 2);
  console.log(json);
  if (process.env.OUT) writeFileSync(process.env.OUT, `${json}\n`);
  
  const inWindow = [result.created, result.paid, result.ready].map((s) => s.inWindow);
  const bad = result.doubleAssignments + overCapacity + mismatched + result.slotsNotReleased;
  process.exit(bad || delivered !== ORDERS || inWindow.some((count) => count !== ORDERS) || Object.keys(failures).length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
