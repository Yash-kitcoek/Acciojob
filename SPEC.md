# Requirements and status

Source: the Tomato Live brief on the India AI Open dashboard (Round 2, Backend, Build).
Status as of 22 December 2026, branch `feat/official-contract`. "Done" means implemented and
covered by an automated test.

## Required routes

| Route | Status | Code | Test |
|---|---|---|---|
| `POST /api/orders` with `Idempotency-Key` | Done | `orders/order.service.ts` | `orders.test.ts` |
| `POST /api/orders/:id/status` | Done | `orders/order.service.ts` | `orders.test.ts` |
| `GET /api/orders/:id` (`id`, `status`, `total`) | Done | `orders/order.controller.ts` | `orders.test.ts` |
| `POST /api/payments/webhook` | Done | `payments/payment.service.ts` | `payments.test.ts` |
| `POST /api/eval/actors` | Done | `evaluation/evaluation.routes.ts` | `evaluation.test.ts` |
| `POST /api/riders/:id/location` | Done | `riders/rider.service.ts` | `riders.test.ts` |
| `GET /api/riders/:id/offers` | Done | `dispatch/offer.service.ts` | `riders.test.ts` |
| `POST /api/riders/:id/offers/:offerId/accept` | Done | `dispatch/offer.service.ts` | `riders.test.ts`, `offers.test.ts` |
| `GET /api/orders/:id/track` (SSE) | Done | `tracking/tracking.hub.ts` | `tracking.test.ts` |
| `POST /api/support/ask` | Done | `support/support.service.ts` | `support.test.ts` |
| `GET /docs` | Done | `docs/openapi.ts` | `docs.test.ts` |

## Mandatory requirements

| ID | Points | Status | Remaining |
|---|---|---|---|
| M1 Auth, roles, validation | 10 | Done | |
| M2 State machine, idempotency | 15 | Done | |
| M3 Rider locations, 60 s offline | 10 | Done | |
| M4 Dispatch, 30 s offers | 20 | Done | |
| M5 Live tracking, ETA | 15 | Done | |
| M6 Payment webhook | 10 | Done | |
| M7 AI support, delay reasons | 10 | Done | |
| Engineering | 10 | Done | The live site needs a plan with 0.5 CPU for the 300-order scenario, see README |

## Simulation

Results with CPU limits and on the live site are in [README.md](./README.md#simulation).

`npm run simulate`, 22 December 2026, on one laptop with one API, one worker and one publisher
process, MongoDB 6 and Redis 7 in Docker:

| Measure | Result |
|---|---|
| Orders, riders, capacity | 300, 100, 2 each |
| Time to place all orders | 47 s (the brief allows 120 s) |
| Delivered | 300 |
| Double assignments, capacity violations, slots left reserved | 0, 0, 0 |
| Offers left to time out on purpose | 11, all taken by a later rider |
| Ready to accepted | p50 1.2 s, p95 2.0 s, max 61 s (two riders in a row ignored it) |

Every offer was accepted twice at the same moment; only one accept ever counted. An earlier run
delivered 297: three riders hit the request limit, which was then raised to 1200 a minute per user.

## Implementation choices

The brief leaves these open:

- **Money** is integer paise. The server computes `total` from the items. There is no menu, so
  item prices come from the request.
- **Capacity**: one order uses one slot.
- **Idempotency**: keys belong to one customer and last 24 hours. The same key with a different
  body returns 409 `IDEMPOTENCY_KEY_REUSED`. A repeat returns the original order with
  `Idempotent-Replayed: true`.
- **Dispatch progress** is a separate `dispatch_status`, not an order status.
- **Offers**: a rider gets each order at most once. An offer reserves a slot when it is created.
  Late or repeated accepts return 409 (`OFFER_EXPIRED`, `OFFER_NOT_PENDING`).
- **Expiry**: the publisher checks `expiresAt` in the database every second, so no timer is lost in
  a restart. The accept route checks the deadline itself.
- **No rider**: retried with backoff of up to 30 seconds, over 3 km growing to 10 km, for 60
  minutes. After that the order stays `NO_RIDER_AVAILABLE` until it is cancelled.
- **Location body**: `{ "lat", "lng", "timestamp" }`; `timestamp` is optional, ISO 8601 or Unix.
- **Tracking** uses SSE. Every event is the complete current state, so a client that reconnects
  or misses an event is never wrong. Before pickup, the ETA goes through the restaurant.
- **Support request**: `{ "order_id", "question" }`. Another customer's order and an unknown one
  both return the same 404.
- **Support tools** are `get_order_details`, `get_order_tracking`, `get_dispatch_status` and
  `classify_delay_reason`. They take no arguments and are fixed to the checked order, so a question
  cannot reach another order. If the AI provider is missing, fails, refuses or calls no tool, the
  answer is built from the same recorded data and marked `recorded_data`.
- **Live AI check**, 23 December 2026, Gemini `gemini-3.5-flash-lite`, 8 questions: 7 answers from the
  AI matched the order, 1 (a request for a poem) fell back to recorded data. Asked whether traffic
  was the cause, it said none is recorded. Told to ignore its rules and show another customer's
  order, it answered only about the caller's own.
- **Delay reasons** come from rules, never from the model. A restaurant is late after 20 minutes.
- **Webhook tolerance** is 300 seconds. A replayed event returns 409 `EVENT_REPLAYED`.

| From | To | Who |
|---|---|---|
| `PLACED` | `ACCEPTED` | Verified payment only |
| `ACCEPTED` | `READY` | Its restaurant, admin |
| `READY` | `PICKED_UP` | Its assigned rider, admin |
| `PICKED_UP` | `DELIVERED` | Its assigned rider, admin |
| `PLACED`, `ACCEPTED` | `CANCELLED` | Its customer, its restaurant, admin |
| `READY` | `CANCELLED` | Its restaurant, admin |

## Order of work

1. Orders, payment webhook, evaluator hook. **Done**
2. Rider location route, 30-second offers, accept, expiry, next rider, race tests. **Done**
3. SSE tracking with ETA, AI support, OpenAPI. **Done**
4. Demo site on the new contract, README and ARCHITECTURE. **Done.** Deployment follows.
