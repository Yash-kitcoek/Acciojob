/**
 * Plays a rush hour over the public API: riders move, ping, accept and deliver while orders
 * arrive. Checks from the outside that no order gets two riders and no rider exceeds capacity.
 *
 *   BASE_URL=http://localhost:4000 PAYMENT_WEBHOOK_SECRET=... npm run simulate -- [orders] [riders] [seconds]
 *
 * The defaults are the brief's scenario: 300 orders and 100 riders in 2 minutes.
 */
import { createHmac, randomUUID } from 'crypto';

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
  offers: { offer_id: string; order_id: string }[];
  riders: Actor[];
  restaurants: Actor[];
  customers: Actor[];
}
type Actor = { id: string; token: string };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const any = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)];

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

const readyAt = new Map<string, number>();
const acceptedBy = new Map<string, string[]>();
const waits: number[] = [];
const deliveredIds = new Set<string>();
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
  const payment = JSON.stringify({
    id: randomUUID(),
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total },
  });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', SECRET!).update(`${t}.${payment}`).digest('hex');
  await call('POST', '/api/payments/webhook', undefined, payment, { 'X-Signature': `t=${t},v1=${v1}` });
  const ready = await call('POST', `/api/orders/${order.id}/status`, restaurant.token, { status: 'READY' });
  if (ready.status === 200) readyAt.set(order.id, Date.now());
  return order.id;
}

async function rideLoop(rider: Actor) {
  const position = { ...NEAR };
  const ignoredOffers = new Set<string>();
  let carrying = 0;
  
  const deliver = async (orderId: string) => {
    await sleep(3000 + Math.random() * 3000);
    await call('POST', `/api/orders/${orderId}/status`, rider.token, { status: 'PICKED_UP' });
    await sleep(3000 + Math.random() * 3000);
    carrying--; // before the request, so the count never overstates what the server allowed
    const done = await call('POST', `/api/orders/${orderId}/status`, rider.token, { status: 'DELIVERED' });
    if (done.status === 200) deliveredIds.add(orderId);
  };
  
  await sleep(Math.random() * 1000);
  for (let tick = 0; running; tick++) {
    if (tick % 5 === 0) {
      position.lat += (Math.random() - 0.5) * 0.002;
      position.lng += (Math.random() - 0.5) * 0.002;
      await call('POST', `/api/riders/${rider.id}/location`, rider.token, position);
    }
    const { body } = await call('GET', `/api/riders/${rider.id}/offers`, rider.token);
    for (const { offer_id: offerId, order_id: orderId } of body.offers ?? []) {
      if (ignoredOffers.has(offerId)) continue;
      offersSeen++;
      if (Math.random() < IGNORE_RATE) {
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
        deliver(orderId);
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
  for (let i = 0; i < ORDERS; i++) {
    const customer = any(actors.customers as Actor[]);
    placing.push(
      placeOrder(customer, any(actors.restaurants as Actor[])).then((id) => {
        if (id) customers.set(id, customer);
        return id;
      })
    );
    await sleep((SECONDS * 1000) / ORDERS);
  }
  await Promise.all(placing);
  const placedIn = (Date.now() - startedAt) / 1000;
  
  // Long enough for an ignored offer to time out and be delivered by the next rider
  const deadline = Date.now() + 90000;
  const ownDelivered = () => [...customers.keys()].filter((id) => deliveredIds.has(id)).length;
  while (ownDelivered() < ORDERS && Date.now() < deadline) await sleep(250);
  const delivered = ownDelivered();
  running = false;
  await Promise.all(riding);
  
  // Compare with what the server saved
  let mismatched = 0;
  await Promise.all(
    [...customers].map(async ([id, customer]) => {
      const { body } = await call('GET', `/api/orders/${id}`, customer.token);
      if (body.status !== 'DELIVERED' || body.rider_id !== acceptedBy.get(id)?.[0]) mismatched++;
    })
  );
  const slots = await Promise.all(
    (actors.riders as Actor[]).map(async (r) => (await call('GET', '/api/riders/me', r.token)).body.availableCapacityUnits)
  );
  
  waits.sort((a, b) => a - b);
  const percentile = (p: number) => waits[Math.min(waits.length - 1, Math.floor(waits.length * p))];
  const failed = Object.values(failures).reduce((a, b) => a + b, 0);
  const result = {
    target: BASE_URL,
    node: process.version,
    orders: ORDERS,
    ordersCreated: customers.size,
    riders: RIDERS,
    ordersPlacedInSeconds: Math.round(placedIn),
    totalSeconds: Math.round((Date.now() - startedAt) / 1000),
    delivered,
    pending: ORDERS - delivered,
    offers: offersSeen,
    offersLeftToExpire: ignored,
    doubleAssignments: [...acceptedBy.values()].filter((riders) => riders.length > 1).length,
    capacityViolations: overCapacity,
    ordersNotMatchingServer: mismatched,
    slotsNotReleased: slots.filter((free) => free !== CAPACITY).length,
    requests,
    errorRatePercent: Number(((100 * failed) / requests).toFixed(2)),
    readyToAcceptedMs: {
      average: Math.round(waits.reduce((a, b) => a + b, 0) / waits.length),
      p50: percentile(0.5), p95: percentile(0.95), max: waits[waits.length - 1],
    },
    unexpectedResponses: failures,
  };
  console.log(JSON.stringify(result, null, 2));
  
  const bad = result.doubleAssignments + overCapacity + mismatched + result.slotsNotReleased;
  process.exit(bad || delivered !== ORDERS || Object.keys(failures).length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
