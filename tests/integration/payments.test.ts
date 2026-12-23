import { createHmac } from 'crypto';
import { gzipSync } from 'zlib';
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { Order } from '../../src/modules/orders/order.model';
import { PaymentEvent } from '../../src/modules/payments/payment-event.model';
import { OrderStatus } from '../../src/shared/types';
import { clearDatabase, createOrder, signature } from '../helpers';

const app = createApp();

const event = (orderId: string, overrides: object = {}, id = 'evt-1') =>
  JSON.stringify({ id, type: 'payment.succeeded', data: { order_id: orderId, amount: 24900 }, ...overrides });

function send(rawBody: string, header: string | undefined = signature(rawBody), type = 'application/json') {
  const req = request(app).post('/api/payments/webhook').set('Content-Type', type);
  if (header) req.set('X-Signature', header);
  return req.send(rawBody);
}

const placed = () => createOrder({ status: OrderStatus.PLACED });

async function expectRejected(orderId: string, response: request.Response, status: number, code: string) {
  expect([response.status, response.body.error?.code]).toEqual([status, code]);
  expect(await Order.findById(orderId)).toMatchObject({ status: 'PLACED', paymentStatus: 'PENDING' });
  expect(await PaymentEvent.countDocuments()).toBe(0);
}

describe('Payment webhook', () => {
  beforeEach(clearDatabase);

  it('accepts the order after a valid payment', async () => {
    const order = await placed();
    expect((await send(event(order.id))).status).toBe(200);
    expect(await Order.findById(order.id)).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'PAID' });
  });

  it('verifies the exact bytes received, whatever the spacing or content type', async () => {
    const order = await placed();
    const spaced = JSON.stringify(JSON.parse(event(order.id)), null, 3);
    expect((await send(spaced, '', 'text/plain')).status).toBe(400);
    expect((await send(spaced, signature(spaced), 'text/plain')).status).toBe(200);
  });

  it('refuses a compressed body, whose bytes are not the signed ones', async () => {
    const order = await createOrder({ status: 'PLACED' });
    const body = event(order.id);
    const response = await request(app)
      .post('/api/payments/webhook')
      .set({ 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'X-Signature': signature(body) })
      .serialize((data) => data as unknown as string)
      .send(gzipSync(body));
    expect(response.status).toBe(415);
    expect((await Order.findById(order.id))!.status).toBe('PLACED');
  });

  it('rejects forged, modified, malformed and stale signatures', async () => {
    const order = await placed();
    const body = event(order.id);
    const now = Math.floor(Date.now() / 1000);

    await expectRejected(order.id, await send(body, `t=${now},v1=${'0'.repeat(64)}`), 401, 'INVALID_SIGNATURE');
    await expectRejected(order.id, await send(`${body} `, signature(body)), 401, 'INVALID_SIGNATURE');
    const t = String(now);
    const wrongSecret = createHmac('sha256', 'another-secret').update(`${t}.${body}`).digest('hex');
    await expectRejected(order.id, await send(body, `t=${t},v1=${wrongSecret}`), 401, 'INVALID_SIGNATURE');
    await expectRejected(order.id, await send(body, 'v1=abc'), 400, 'MALFORMED_SIGNATURE');
    await expectRejected(order.id, await send(body, signature(body, now - 301)), 401, 'STALE_SIGNATURE');
    // Moving the timestamp forward without the secret breaks the signature
    const moved = signature(body, now - 301).replace(/^t=\d+/, `t=${now}`);
    await expectRejected(order.id, await send(body, moved), 401, 'INVALID_SIGNATURE');
  });

  it('rejects wrong amounts, types, bodies and unknown orders', async () => {
    const order = await placed();
    const amount = event(order.id, { data: { order_id: order.id, amount: 1 } });
    await expectRejected(order.id, await send(amount), 422, 'AMOUNT_MISMATCH');
    await expectRejected(order.id, await send(event(order.id, { type: 'payment.failed' })), 422, 'UNSUPPORTED_EVENT_TYPE');
    await expectRejected(order.id, await send('{}'), 400, 'VALIDATION_ERROR');
    for (const amount of [249.5, -24900, 0, 2 ** 53, '24900']) {
      const body = event(order.id, { data: { order_id: order.id, amount } });
      await expectRejected(order.id, await send(body), 400, 'VALIDATION_ERROR');
    }
    await expectRejected(order.id, await send(event('0'.repeat(24))), 404, 'NOT_FOUND');
    await expectRejected(order.id, await send(event('nonsense')), 404, 'NOT_FOUND');
  });

  it('does not revive a cancelled order', async () => {
    const order = await createOrder({ status: OrderStatus.CANCELLED });
    const response = await send(event(order.id));
    expect([response.status, response.body.error.code]).toEqual([409, 'ILLEGAL_TRANSITION']);
    expect(await Order.findById(order.id)).toMatchObject({ status: 'CANCELLED', paymentStatus: 'PENDING' });
  });

  it('processes an event once under 20 concurrent deliveries and later replays', async () => {
    const order = await placed();
    const body = event(order.id);
    const statuses = (await Promise.all(Array.from({ length: 20 }, () => send(body)))).map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(19);

    expect((await send(body)).body.error.code).toBe('EVENT_REPLAYED');
    // A different event cannot pay for the same order twice
    expect((await send(event(order.id, {}, 'evt-2'))).body.error.code).toBe('ILLEGAL_TRANSITION');
    expect(await PaymentEvent.countDocuments()).toBe(1);
  });
});
