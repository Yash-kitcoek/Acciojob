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
| `POST /api/riders/:id/location` | Missing: only `/api/riders/me/location` | | |
| `GET /api/riders/:id/offers` | Missing | | |
| `POST /api/riders/:id/offers/:offerId/accept` | Missing | | |
| `GET /api/orders/:id/track` | Missing: Socket.IO and `/api/tracking/:orderId` exist | | |
| `POST /api/support/ask` | Missing | | |
| `GET /docs` | Missing | | |

## Mandatory requirements

| ID | Points | Status | Remaining |
|---|---|---|---|
| M1 Auth, roles, validation | 10 | Mostly done | Rider ownership on the new rider routes |
| M2 State machine, idempotency | 15 | Done | Cancelling must also cancel a pending offer |
| M3 Rider locations, 60 s offline | 10 | Partial | Exact route |
| M4 Dispatch, 30 s offers | 20 | Partial | Riders are assigned directly; offers, accept, expiry and next rider are missing |
| M5 Live tracking, ETA | 15 | Partial | SSE route with snapshot and heartbeat |
| M6 Payment webhook | 10 | Done | |
| M7 AI support, delay reasons | 10 | Missing | All of it |
| Engineering | 10 | Partial | OpenAPI, README and ARCHITECTURE updates, 100 riders and 300 orders in 2 minutes |

## Data model gaps

| Collection | Status |
|---|---|
| orders, restaurants, idempotency records, payment events, outbox events, riders, assignments | Exist |
| offers (`PENDING`, `ACCEPTED`, `EXPIRED`, `CANCELLED`, `SUPERSEDED`, one pending per order) | Missing |

## Implementation choices

The brief leaves these open:

- **Money** is integer paise. The server computes `total` from the items. There is no menu, so
  item prices come from the request.
- **Capacity**: one order uses one slot.
- **Idempotency**: keys belong to one customer and last 24 hours. The same key with a different
  body returns 409 `IDEMPOTENCY_KEY_REUSED`. A repeat returns the original order with
  `Idempotent-Replayed: true`.
- **Dispatch progress** is a separate `dispatch_status`, not an order status.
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
2. Rider location route, 30-second offers, accept, expiry, next rider, race tests.
3. SSE tracking with ETA, AI support, OpenAPI.
4. Demo site on the new contract, load test, README and ARCHITECTURE, deployment.
