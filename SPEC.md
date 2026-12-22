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
| `GET /api/orders/:id/track` | Missing: Socket.IO and `/api/tracking/:orderId` exist | | |
| `POST /api/support/ask` | Missing | | |
| `GET /docs` | Missing | | |

## Mandatory requirements

| ID | Points | Status | Remaining |
|---|---|---|---|
| M1 Auth, roles, validation | 10 | Done | |
| M2 State machine, idempotency | 15 | Done | |
| M3 Rider locations, 60 s offline | 10 | Done | |
| M4 Dispatch, 30 s offers | 20 | Done | |
| M5 Live tracking, ETA | 15 | Partial | SSE route with snapshot and heartbeat |
| M6 Payment webhook | 10 | Done | |
| M7 AI support, delay reasons | 10 | Missing | All of it |
| Engineering | 10 | Partial | OpenAPI, README and ARCHITECTURE updates, simulation against the deployed site |

## Simulation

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
3. SSE tracking with ETA, AI support, OpenAPI.
4. Demo site on the new contract, load test, README and ARCHITECTURE, deployment.
