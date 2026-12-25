/** The public contract, served at /docs. tests/integration/docs.test.ts checks it against the routes. */

import { DelayReason, HELD_UP } from '../modules/support/delay';
import { FACTS } from '../modules/support/facts';

type Schema = Record<string, unknown>;

const string = { type: 'string' };
const id = { type: 'string', example: '6b2a7a74b586d9c8e0663caf' };
const integer = { type: 'integer' };
const nullable = (schema: Schema) => ({ ...schema, nullable: true });
const list = (items: Schema) => ({ type: 'array', items });
const object = (properties: Record<string, Schema>, optional: string[] = []) => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter((key) => !optional.includes(key)),
});
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: Schema) => ({ content: { 'application/json': { schema } } });
const body = (schema: Schema) => ({ requestBody: { required: true, ...json(schema) } });
const pathParam = (name: string) => ({ name, in: 'path', required: true, schema: id });

const ERRORS: Record<number, string> = {
  400: 'Invalid input',
  401: 'Missing or invalid token',
  403: 'Not allowed for this user',
  404: 'Not found',
  409: 'Conflicts with the current state',
  422: 'Understood but not acceptable',
  429: 'Too many requests',
};

function responses(status: number, description: string, schema: Schema, errors: number[]) {
  return {
    responses: {
      [status]: { description, ...json(schema) },
      ...Object.fromEntries(
        errors.map((code) => [code, { description: ERRORS[code], ...json(ref('Error')) }])
      ),
    },
  };
}

const location = object({ lat: { type: 'number', example: 18.5204 }, lng: { type: 'number', example: 73.8567 } });
const orderStatus = {
  type: 'string',
  enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
};
const dispatchStatus = {
  type: 'string',
  enum: ['NOT_QUEUED', 'QUEUED', 'OFFER_PENDING', 'NO_RIDER_AVAILABLE', 'ASSIGNED'],
};
const item = object({
  name: { type: 'string', example: 'Paneer thali' },
  quantity: { ...integer, minimum: 1, example: 2 },
  price: { ...integer, minimum: 1, example: 24900, description: 'Paise for one' },
});
const noAuth = { security: [] };

/** The delay part of the metrics; the real answer has more fields. */
const metricsExample = (unfinished: number, counts: Partial<Record<DelayReason, number>>) => ({
  last_24_hours: {
    unfinished_orders: unfinished,
    delay_reasons: HELD_UP.map((reason) => ({ reason, count: counts[reason] ?? 0 })).sort((a, b) => b.count - a.count),
  },
});

export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live',
    version: '1.0.0',
    description: [
      'Order dispatch and live delivery tracking.',
      '',
      'Money is integer paise. To try the API: call `POST /api/eval/actors`, copy a token into **Authorize**, place an order as a customer, pay with a signed webhook, then mark it `READY` as the restaurant.',
      '',
      'Order flow: `PLACED` > `ACCEPTED` (payment only) > `READY` > `PICKED_UP` > `DELIVERED`. Customers may cancel before `READY`; restaurants before pickup.',
    ].join('\n'),
  },
  servers: [{ url: '/' }],
  security: [{ bearer: [] }],
  components: {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      Error: object({ error: object({ message: string, code: { type: 'string', example: 'NOT_FOUND' } }) }),
      Order: object({
        id,
        status: orderStatus,
        total: { ...integer, example: 49800 },
        payment_status: { type: 'string', enum: ['PENDING', 'PAID'] },
        dispatch_status: dispatchStatus,
        customer_id: string,
        restaurant_id: id,
        rider_id: nullable(id),
        items: list(item),
        pickup_location: location,
        delivery_location: location,
        created_at: string,
        updated_at: string,
      }),
      Tracking: object({
        order_id: id,
        status: orderStatus,
        dispatch_status: dispatchStatus,
        rider: nullable(
          object({
            lat: { type: 'number' },
            lng: { type: 'number' },
            recorded_at: string,
            is_stale: { type: 'boolean', description: 'No ping for over 60 seconds' },
          })
        ),
        eta_minutes: nullable({ ...integer, description: 'Straight-line estimate' }),
      }),
    },
  },
  paths: {
    '/api/eval/actors': {
      post: {
        tags: ['Evaluation'],
        summary: 'Create test riders, restaurants and customers with tokens',
        description: 'Only available when `ENABLE_EVAL_ACTORS=true`.',
        ...noAuth,
        ...body(
          object({
            riders: { ...integer, example: 10 },
            restaurants: { ...integer, example: 2 },
            customers: { ...integer, example: 5 },
            near: location,
            rider_capacity: { ...integer, example: 2 },
          }, ['rider_capacity'])
        ),
        ...responses(201, 'Created', object({
          riders: list(object({ id, token: string, capacity: integer })),
          restaurants: list(object({ id, token: string })),
          customers: list(object({ id: string, token: string })),
        }), [400]),
      },
    },
    '/api/orders': {
      post: {
        tags: ['Orders'],
        summary: 'Place an order (customer)',
        description:
          'Repeating a request with the same `Idempotency-Key` within 24 hours returns the first order. The same key with a different body returns 409.',
        parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: string, example: 'order-1' }],
        ...body(object({ restaurant_id: id, items: list(item), delivery_location: location })),
        ...responses(201, 'The order', ref('Order'), [400, 401, 403, 404, 409]),
      },
    },
    '/api/orders/my-orders': {
      get: {
        tags: ['Orders'],
        summary: 'List your latest orders (customer)',
        ...responses(200, 'Orders', object({ orders: list(ref('Order')) }), [401, 403]),
      },
    },
    '/api/orders/{id}': {
      get: {
        tags: ['Orders'],
        summary: 'Get an order (its customer, restaurant or rider, or an admin)',
        parameters: [pathParam('id')],
        ...responses(200, 'The order', ref('Order'), [400, 401, 403, 404]),
      },
    },
    '/api/orders/{id}/status': {
      post: {
        tags: ['Orders'],
        summary: 'Change the status',
        description:
          'Restaurant: `READY`, `CANCELLED`. Assigned rider: `PICKED_UP`, `DELIVERED`. Customer: `CANCELLED` before `READY`. `ACCEPTED` is set only by a verified payment.',
        parameters: [pathParam('id')],
        ...body(object({ status: { ...orderStatus, example: 'READY' } })),
        ...responses(200, 'The order', ref('Order'), [400, 401, 403, 404, 409]),
      },
    },
    '/api/orders/{id}/track': {
      get: {
        tags: ['Tracking'],
        summary: 'Follow an order live (Server-Sent Events)',
        description:
          'Sends the current state at once, then again after every status change or rider ping. Every event is a complete `Tracking` object, so after reconnecting nothing needs replaying. A comment line is sent every 15 seconds to keep the connection open.',
        parameters: [pathParam('id')],
        responses: {
          200: { description: 'Event stream', content: { 'text/event-stream': { schema: ref('Tracking') } } },
          403: { description: ERRORS[403], ...json(ref('Error')) },
          404: { description: ERRORS[404], ...json(ref('Error')) },
        },
      },
    },
    '/api/orders/{id}/dispatch': {
      get: {
        tags: ['Operations'],
        summary: 'Why each rider was offered an order or passed over (its restaurant, admin)',
        description: 'Kept for 7 days. Distances only, no positions.',
        parameters: [pathParam('id')],
        ...responses(200, 'Decisions', object({
          order_id: id,
          dispatch_status: dispatchStatus,
          decisions: list(object({
            at: string,
            outcome: { type: 'string', enum: ['OFFERED', 'NO_CANDIDATES', 'OFFER_EXPIRED', 'RIDER_WENT_OFFLINE'] },
            attempt: integer,
            waited_ms: nullable(integer),
            radius_meters: nullable(integer),
            candidates: list(object({
              rider_id: id,
              distance_meters: nullable(integer),
              decision: { type: 'string', enum: ['OFFERED', 'SKIPPED'] },
              reason: { type: 'string', enum: ['NEAREST_ELIGIBLE', 'SAME_ROUTE', 'BATCH_PREFERRED', 'OFFLINE', 'STALE_LOCATION', 'INSUFFICIENT_CAPACITY', 'ALREADY_OFFERED', 'RESERVATION_CONFLICT', 'OFFER_EXPIRED', 'RIDER_WENT_OFFLINE'] },
            })),
          })),
        }), [400, 401, 403, 404]),
      },
      post: {
        tags: ['Operations'],
        summary: 'Search for a rider again (its restaurant, admin)',
        description: 'For an order whose own search has stopped. Returns 409 when a rider already has the order or an open offer for it.',
        parameters: [pathParam('id')],
        ...responses(202, 'Queued', object({ order_id: id, dispatch_status: dispatchStatus }), [400, 401, 403, 404, 409]),
      },
    },
    '/api/ops/metrics': {
      get: {
        tags: ['Operations'],
        summary: 'Counts and dispatch times for the last 24 hours, the state now, and safety checks over all data (admin)',
        description:
          '`last_24_hours.delay_reasons` counts unfinished orders created in the last 24 hours that are held up, each once, by the same rules as the support answers. The newest 2000 are looked at. Orders on time or on their way are only part of `unfinished_orders`.',
        responses: {
          200: {
            description: 'Metrics',
            content: {
              'application/json': {
                schema: object({
                  generated_at: string,
                  last_24_hours: {
                    ...object({
                      unfinished_orders: integer,
                      delay_reasons: list(object({ reason: { type: 'string', enum: HELD_UP }, count: integer })),
                    }),
                    additionalProperties: true,
                  },
                  now: { type: 'object' },
                  all_time: { type: 'object' },
                  offer_seconds: integer,
                }),
                examples: {
                  delayed: { summary: 'Some orders are held up', value: metricsExample(60, { RESTAURANT_PREPARATION_DELAY: 12, RIDER_SEARCH_DELAY: 8 }) },
                  nothing_late: { summary: 'No delayed orders', value: metricsExample(4, {}) },
                  unknown: { summary: 'Not enough recorded data', value: metricsExample(3, { UNKNOWN_OR_INSUFFICIENT_DATA: 2 }) },
                },
              },
            },
          },
          401: { description: ERRORS[401], content: { 'application/json': { schema: ref('Error'), example: { error: { message: 'No token provided', code: 'UNAUTHORIZED' } } } } },
          403: { description: ERRORS[403], content: { 'application/json': { schema: ref('Error'), example: { error: { message: 'Insufficient permissions', code: 'FORBIDDEN' } } } } },
        },
      },
    },
    '/api/riders/me': {
      get: {
        tags: ['Riders'],
        summary: 'Get your rider profile',
        ...responses(200, 'Profile', { type: 'object' }, [401, 403]),
      },
    },
    '/api/riders/me/availability': {
      patch: {
        tags: ['Riders'],
        summary: 'Go online or offline',
        ...body(object({ isOnline: { type: 'boolean' } })),
        ...responses(200, 'Availability', { type: 'object' }, [400, 401, 403]),
      },
    },
    '/api/riders/{id}/location': {
      post: {
        tags: ['Riders'],
        summary: 'Send a location ping, every 5 seconds',
        description:
          'A rider silent for 60 seconds is offline and gets no offers. The server clock decides: the 60 seconds count from when the position was taken, but never from later than its arrival. `accepted` is false, and nothing changes, when a newer position is stored or this one is 60 seconds old.',
        parameters: [pathParam('id')],
        ...body(
          object({
            lat: { type: 'number', example: 18.5204 },
            lng: { type: 'number', example: 73.8567 },
            timestamp: { oneOf: [{ type: 'string', format: 'date-time' }, { type: 'number' }], description: 'Optional: when the phone took the position, as ISO 8601 with a time zone or Unix time in seconds or milliseconds. Without it, the server time of arrival is used' },
          }, ['timestamp'])
        ),
        ...responses(200, 'Received', object({ accepted: { type: 'boolean' }, received_at: string }), [400, 401, 403, 404, 429]),
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        tags: ['Riders'],
        summary: 'List your open offers',
        parameters: [pathParam('id')],
        ...responses(200, 'Offers', object({ offers: list(object({ offer_id: id, order_id: id })) }), [400, 401, 403]),
      },
    },
    '/api/riders/{id}/offers/stream': {
      get: {
        tags: ['Riders'],
        summary: 'Hear about offers at once (Server-Sent Events)',
        description: 'Sends the complete list of open offers on connecting and after every change. It never assigns an order: accept with the route below.',
        parameters: [pathParam('id')],
        responses: {
          200: { description: 'Event stream', content: { 'text/event-stream': { schema: object({ offers: list(object({ offer_id: id, order_id: id, expires_at: string })) }) } } },
          403: { description: ERRORS[403], ...json(ref('Error')) },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        tags: ['Riders'],
        summary: 'Accept an offer within 30 seconds',
        description: 'Late or repeated accepts return 409 (`OFFER_EXPIRED`, `OFFER_NOT_PENDING`). So does an accept after 60 seconds without a location (`RIDER_OFFLINE`); the order then goes to the next rider.',
        parameters: [pathParam('id'), pathParam('offerId')],
        ...responses(200, 'Accepted', object({ offer_id: id, order_id: id, status: string }), [400, 401, 403, 404, 409]),
      },
    },
    '/api/payments/webhook': {
      post: {
        tags: ['Payments'],
        summary: 'Receive a signed payment event',
        description:
          '`X-Signature: t=<unix seconds>,v1=<hex>` where hex is HMAC-SHA256 of `<t>.<raw body>`. Errors: `MALFORMED_SIGNATURE` 400, `INVALID_SIGNATURE` and `STALE_SIGNATURE` (over 5 minutes) 401, `EVENT_REPLAYED` 409, `AMOUNT_MISMATCH` and `UNSUPPORTED_EVENT_TYPE` 422.',
        ...noAuth,
        parameters: [{ name: 'X-Signature', in: 'header', required: true, schema: string }],
        ...body(
          object({
            id: { type: 'string', example: 'evt_1' },
            type: { type: 'string', enum: ['payment.succeeded'] },
            data: object({ order_id: id, amount: { ...integer, example: 49800 } }),
          })
        ),
        ...responses(200, 'Order accepted', object({ received: { type: 'boolean' }, order_id: id, status: string }), [400, 401, 404, 409, 422]),
      },
    },
    '/api/support/ask': {
      post: {
        tags: ['Support'],
        summary: 'Ask about an order',
        description:
          'The AI looks up the order through tools and chooses which facts answer the question; the server writes the sentences from recorded data. `source` is `recorded_data` when the server had to choose by itself. `delay` is a rule-based classification for operations.',
        ...body(object({ order_id: id, question: { type: 'string', maxLength: 500, example: 'Where is my order?' } })),
        ...responses(200, 'Answer', object({
          order_id: id,
          answer: string,
          source: { type: 'string', enum: ['ai', 'recorded_data'] },
          facts: list({ type: 'string', enum: [...FACTS] }),
          tools_called: list(string),
          delay: object({
            reason: {
              type: 'string',
              enum: ['AWAITING_PAYMENT', 'RESTAURANT_PREPARATION_DELAY', 'RIDER_SEARCH_DELAY', 'RIDER_OFFER_EXPIRED', 'WAITING_FOR_PICKUP', 'RIDER_EN_ROUTE', 'LOCATION_STALE', 'NO_DELAY_OBSERVED', 'ORDER_CLOSED', 'UNKNOWN_OR_INSUFFICIENT_DATA'],
            },
            confidence: { type: 'string', enum: ['HIGH', 'MEDIUM', 'NONE'] },
            evidence: list(string),
          }),
        }), [400, 401, 404, 429]),
      },
    },
    '/health/ready': {
      get: {
        tags: ['Health'],
        summary: 'Check the database and queue',
        ...noAuth,
        ...responses(200, 'Ready', { type: 'object' }, []),
      },
    },
  },
};
