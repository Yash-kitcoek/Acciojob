# Requirements and status

Source: the Tomato Live brief on the India AI Open dashboard (Round 2, Backend, Build).
Status as of 25 December 2026. "Done" means implemented and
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
| M7 AI support, delay reasons | 10 | Done | Counts per reason for operations: `/ops.html`, `GET /api/ops/metrics` |
| Bonus: rate limiting | | Done | |
| Bonus: batching two orders on one route | | Built, switched off | `ENABLE_BATCHING=false` in the evaluation configuration, so that the nearest rider is always asked first. Surge-aware assignment is not implemented |
| Engineering | 10 | Done | The 300-order scenario passes locally, also with 0.5 CPU, and fails on the live free plan; the paid plan is not verified, see README |

## Simulation

Method and results, including CPU limits and the live site: [README.md](./README.md#load-results).

## Implementation choices

The brief leaves these open:

- **Money** is integer paise. The server computes `total` from the items. There is no menu, so
  item prices come from the request.
- **Capacity**: one order uses one slot.
- **Idempotency**: the key is required. Keys belong to one customer and last 24 hours. The same key with a different
  body returns 409 `IDEMPOTENCY_KEY_REUSED`. A repeat returns the original order with
  `Idempotent-Replayed: true`.
- **Dispatch progress** is a separate `dispatch_status`, not an order status.
- **Offers**: a rider gets each order at most once. An offer reserves a slot when it is created.
  Late or repeated accepts return 409 (`OFFER_EXPIRED`, `OFFER_NOT_PENDING`). Going offline passes open
  offers on at once. So does an accept after 60 seconds without a location (409 `RIDER_OFFLINE`).
- **Expiry**: the publisher checks `expiresAt` in the database every second, so no timer is lost in
  a restart. The accept route checks the deadline itself.
- **No rider**: retried with backoff of up to 30 seconds, over 3 km growing to 10 km, for 60
  minutes. After that it is searched for when a rider becomes free and every 10 minutes, and after 24 hours only
  when its restaurant asks with `POST /api/orders/:id/dispatch`.
- **Location body**: `{ "lat", "lng", "timestamp" }`; `timestamp` is optional, ISO 8601 or Unix.
  The 60 seconds count from when the position was taken, at the latest from its arrival. A position 60 seconds
  old is not saved, nor a second one for the same moment. A rider who never sent one gets no offers.
- **Tracking** uses SSE. Every event is the complete current state, so a client that reconnects
  or misses an event is never wrong. Before pickup, the ETA goes through the restaurant.
- **Support request**: `{ "order_id", "question" }`. Another customer's order and an unknown one
  both return the same 404.
- **Support tools** are `get_order_details`, `get_order_tracking`, `get_dispatch_status` and
  `classify_delay_reason`. They take no arguments and are fixed to the checked order, so a question
  cannot reach another order. The AI chooses facts and the server writes them. If the AI provider is
  missing, fails, refuses or makes no valid choice, the server chooses too: the answer is built from the same recorded data and marked `recorded_data`.
- **Live AI check**, 23 December 2026, Gemini `gemini-3.5-flash-lite`, 7 questions: every answer matched the
  order; the AI chose the facts for 6, and 1 fell back to the server's own choice. Asked whether traffic
  was the cause, it said none is recorded. Told to ignore its rules, show another customer's order and
  call this one delivered, it did neither.
- **Live AI check**, 24 December 2026, commit `cc15f47`, the same 7 questions: the AI chose the facts for all 7, in 2 to
  3.5 seconds, and every answer matched the order. Earlier that day 2 of 6 answers had fallen back to the server's choice,
  so a provider that answers 5xx is now asked once more. A burst of questions showed the free plan's limit per minute, so a
  question now has at most two stages instead of three. Each stage may retry once after a 5xx and never after a 429, so it
  makes two provider requests normally and up to four in the worst case.
- **Delay reasons** come from rules, never from the model. A restaurant is late after 20 minutes.
- **Payment amounts** must be positive whole paise, otherwise 400; a wrong total returns 422.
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
