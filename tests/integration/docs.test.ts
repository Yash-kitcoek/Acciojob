import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { openapi } from '../../src/docs/openapi';
import { locationPingSchema } from '../../src/modules/riders/rider.validation';

const app = createApp();
const operations = Object.entries(openapi.paths).flatMap(([path, methods]) =>
  Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`)
);

describe('API documentation', () => {
  it('is served at /docs', async () => {
    const page = await request(app).get('/docs').redirects(1);
    expect(page.status).toBe(200);
    expect(page.text).toContain('swagger-ui');
    expect((await request(app).get('/docs/swagger-ui-init.js')).text).toContain('/api/support/ask');
  });

  it('covers every route the brief requires', () => {
    expect(operations).toEqual(
      expect.arrayContaining([
        'POST /api/orders',
        'POST /api/orders/{id}/status',
        'POST /api/riders/{id}/location',
        'POST /api/riders/{id}/offers/{offerId}/accept',
        'GET /api/orders/{id}',
        'GET /api/orders/{id}/track',
        'GET /api/riders/{id}/offers',
        'POST /api/payments/webhook',
        'POST /api/support/ask',
        'POST /api/eval/actors',
      ])
    );
  });

  it('asks for a position but not for a timestamp, as the location route does', () => {
    const { schema } = openapi.paths['/api/riders/{id}/location'].post.requestBody.content['application/json'];
    expect(schema).toMatchObject({ required: ['lat', 'lng'], properties: { timestamp: {} } });
    const parse = (body: object) => locationPingSchema.safeParse({ params: { id: '0'.repeat(24) }, body }).success;
    expect([parse({ lat: 18, lng: 73 }), parse({ lat: 18 }), parse({ lng: 73 })]).toEqual([true, false, false]);
  });

  it.each(operations)('%s exists', async (operation) => {
    const [method, path] = operation.split(' ');
    const response = await request(app)[method.toLowerCase() as 'get' | 'post' | 'patch'](
      path.replace(/\{\w+\}/g, '0'.repeat(24))
    );
    expect(response.body?.error?.message).not.toBe('Route not found');
  });
});
