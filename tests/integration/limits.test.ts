import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { clearDatabase, createOrder, createRider, signature, token } from '../helpers';

const app = createApp();
const original = { ...env };

/** Sends requests one after another and returns the answers. */
async function repeat(times: number, send: () => request.Test) {
  const responses: request.Response[] = [];
  for (let i = 0; i < times; i++) responses.push(await send());
  return responses;
}

function expectLimited(response: request.Response) {
  expect(response.status).toBe(429);
  expect(response.body).toEqual({ error: { message: expect.any(String), code: 'RATE_LIMITED' } });
  expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
  expect(response.headers['ratelimit-remaining']).toBe('0');
}

describe('Rate limits', () => {
  beforeEach(clearDatabase);
  afterEach(() => { Object.assign(env, original); });

  it('limits one busy rider without touching another', async () => {
    env.RATE_LIMIT_LOCATION = 3;
    const [busy, calm] = [await createRider(), await createRider()];
    const ping = (id: string) =>
      request(app)
        .post(`/api/riders/${id}/location`)
        .set('Authorization', `Bearer ${token('rider', id)}`)
        .send({ lat: 18.5, lng: 73.8 });
    const responses = await repeat(4, () => ping(busy.id));
    expect(responses.slice(0, 3).map((r) => r.status)).toEqual([200, 200, 200]);
    expectLimited(responses[3]);
    expect((await ping(calm.id)).status).toBe(200);
  });

  it('limits support questions', async () => {
    env.RATE_LIMIT_SUPPORT = 1;
    const order = await createOrder({ customerId: 'curious' });
    const responses = await repeat(2, () =>
      request(app)
        .post('/api/support/ask')
        .set('Authorization', `Bearer ${token('customer', 'curious')}`)
        .send({ order_id: order.id, question: 'Where is it?' })
    );
    expect(responses[0].status).toBe(200);
    expectLimited(responses[1]);
  });

  it('limits refused webhooks but never counts valid ones', async () => {
    env.RATE_LIMIT_WEBHOOK_FAILURES = 2;
    const send = (body: string, header: string) =>
      request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Signature', header)
        .send(body);
    for (let i = 0; i < 4; i++) {
      const { id } = await createOrder({ status: 'PLACED' });
      const body = JSON.stringify({ id: `evt-${i}`, type: 'payment.succeeded', data: { order_id: id, amount: 24900 } });
      expect((await send(body, signature(body))).status).toBe(200);
    }
    const forged = await repeat(3, () => send('{}', `t=1,v1=${'0'.repeat(64)}`));
    expect(forged.slice(0, 2).map((r) => r.status)).toEqual([401, 401]);
    expectLimited(forged[2]);
  });

  it('limits seeding and guessing tokens', async () => {
    env.RATE_LIMIT_EVALUATION = 1;
    const seed = { riders: 0, restaurants: 0, customers: 1, near: { lat: 1, lng: 1 } };
    const seeded = await repeat(2, () => request(app).post('/api/eval/actors').send(seed));
    expect(seeded[0].status).toBe(201);
    expectLimited(seeded[1]);

    env.RATE_LIMIT_AUTH_FAILURES = 2;
    let n = 0;
    const guesses = await repeat(3, () =>
      request(app).get('/api/riders/me').set('Authorization', `Bearer guess-${n++}`)
    );
    expect(guesses.slice(0, 2).map((r) => r.status)).toEqual([401, 401]);
    expectLimited(guesses[2]);
  });
});
