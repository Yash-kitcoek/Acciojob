import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { openapi } from '../../src/docs/openapi';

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

  it.each(operations)('%s exists', async (operation) => {
    const [method, path] = operation.split(' ');
    const response = await request(app)[method.toLowerCase() as 'get' | 'post' | 'patch'](
      path.replace(/\{\w+\}/g, '0'.repeat(24))
    );
    expect(response.body?.error?.message).not.toBe('Route not found');
  });
});
