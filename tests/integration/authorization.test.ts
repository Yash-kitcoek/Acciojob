import { describe, it, expect, beforeAll } from 'vitest';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { offerService } from '../../src/modules/dispatch/offer.service';
import { JWTPayload } from '../../src/shared/types';
import { clearDatabase, createOrder, createRider, token } from '../helpers';

const app = createApp();
type Who = 'nobody' | 'other customer' | 'other restaurant' | 'other rider' | 'rider with an offer';

/** The order belongs to customer-1 and restaurant-1 and is only offered to a rider so far. */
describe('Who may do what', () => {
  const ids = { order: '', rider: '', offer: '' };
  const tokens = {} as Record<Who, string>;

  beforeAll(async () => {
    await clearDatabase();
    ids.rider = (await createRider()).id;
    const other = await createRider({ isOnline: false });
    ids.order = (await createOrder()).id;
    ids.offer = (await offerService.dispatchOrder(ids.order)).offer!.id;
    Object.assign(tokens, {
      'other customer': token('customer', 'customer-2'),
      'other restaurant': token('restaurant', 'restaurant-2'),
      'other rider': token('rider', other.id),
      'rider with an offer': token('rider', ids.rider),
    });
  });

  const routes: [string, string, object | undefined, Partial<Record<Who, number>>][] = [
    // An offer is not an assignment, so even that rider cannot see the order yet
    ['get', '/api/orders/ORDER', undefined, {}],
    ['get', '/api/orders/ORDER/track', undefined, {}],
    ['get', '/api/orders/ORDER/dispatch', undefined, {}],
    ['post', '/api/orders/ORDER/dispatch', undefined, {}],
    ['post', '/api/orders/ORDER/status', { status: 'CANCELLED' }, {}],
    ['post', '/api/orders/ORDER/status', { status: 'PICKED_UP' }, {}],
    ['post', '/api/support/ask', { order_id: 'ORDER', question: 'Where?' }, {
      'other customer': 404, 'other restaurant': 404, 'other rider': 404, 'rider with an offer': 404 }],
    ['post', '/api/riders/RIDER/location', { lat: 1, lng: 1 }, { 'rider with an offer': 200 }],
    ['get', '/api/riders/RIDER/offers', undefined, { 'rider with an offer': 200 }],
    ['get', '/api/ops/metrics', undefined, {}],
  ];
  const who: Who[] = ['nobody', 'other customer', 'other restaurant', 'other rider', 'rider with an offer'];

  it.each(routes)('%s %s %o', async (method, path, body, exceptions) => {
    const fill = (text: string) => text.replace('ORDER', ids.order).replace('RIDER', ids.rider);
    const statuses: Partial<Record<Who, number>> = {};
    for (const person of who) {
      const call = request(app)[method as 'get' | 'post'](fill(path));
      if (person !== 'nobody') call.set('Authorization', `Bearer ${tokens[person]}`);
      statuses[person] = (await call.send(body && JSON.parse(fill(JSON.stringify(body))))).status;
    }
    expect(statuses).toEqual({
      nobody: 401,
      ...Object.fromEntries(who.slice(1).map((person) => [person, 403])),
      ...exceptions,
    });
  });

  it('only lets customers place orders', async () => {
    for (const role of ['restaurant', 'rider', 'admin'] as const) {
      const response = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${token(role, 'x')}`)
        .set('Idempotency-Key', 'k');
      expect(response.status).toBe(403);
    }
  });

  it('rejects expired, unsigned, foreign and wrongly issued tokens', async () => {
    const payload: JWTPayload = { userId: 'customer-1', role: 'customer' };
    const options = { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE };
    const bad = [
      jwt.sign(payload, env.JWT_SECRET, { ...options, expiresIn: -1 }),
      jwt.sign(payload, '', { ...options, algorithm: 'none' }),
      jwt.sign(payload, 'another-secret-that-is-32-characters!', options),
      jwt.sign(payload, env.JWT_SECRET, { ...options, issuer: 'someone-else' }),
    ];
    for (const bearer of bad) {
      const response = await request(app)
        .get(`/api/orders/${ids.order}`)
        .set('Authorization', `Bearer ${bearer}`);
      expect(response.status).toBe(401);
    }
  });
});

describe('Request ids', () => {
  it('returns one for every request and reuses only plain ones', async () => {
    const send = (id?: string) => {
      const call = request(app).get('/health/live');
      return id ? call.set('X-Request-Id', id) : call;
    };
    expect((await send()).headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect((await send('trace-42')).headers['x-request-id']).toBe('trace-42');
    expect((await send('bad id {"level":"error"}')).headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
