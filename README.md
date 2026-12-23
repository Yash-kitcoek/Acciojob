# Tomato Live

Backend for a food delivery service handling 50,000 orders a day in one city. When food is ready,
the nearest available rider is offered the order and has 30 seconds to accept. No order goes to two
riders, no rider carries more than they can, and customers follow the delivery live.

- **Live site**: https://tomato-live-dispatch.onrender.com
- **API docs**: https://tomato-live-dispatch.onrender.com/docs
- **Design**: [ARCHITECTURE.md](./ARCHITECTURE.md)
- **Requirements and status**: [SPEC.md](./SPEC.md)

On the site you play every part: place an order, pay, mark it ready, accept it as the rider or let
the offer time out, and follow the delivery. No login is needed. On the free hosting plan, the first
visit after 15 idle minutes takes about a minute.

## Features

| Feature | Status |
|---|---|
| JWT auth, roles, object-level ownership, one error format, request ids | Implemented and tested |
| Order state machine, required `Idempotency-Key` | Implemented and tested |
| Signed payment webhook, replay-safe | Implemented and tested |
| Rider location, offline 60 seconds after the last position | Implemented and tested |
| Queue-driven dispatch with 30-second offers | Implemented and tested |
| Live tracking (SSE) with ETA | Implemented and tested |
| AI support: the AI chooses facts, the server writes them; delay classification | Implemented and tested |
| OpenAPI at `/docs`, evaluation hook, simulator | Implemented and tested |
| Dispatch audit trail: why each rider was offered an order or passed over | Implemented and tested |
| Rate limits (bonus) | Implemented and tested |
| Rider offer notifications (SSE) | Implemented and tested |
| Operations metrics and page, with a check that every reserved slot adds up | Implemented and tested |
| Full 300-order load on the live site | Partly: works with 0.5 CPU, not on the free plan's 0.1 |
| Batching two orders on one route to one rider (bonus) | Implemented and tested, off by default: the nearest rider comes first |
| Surge-aware assignment (bonus) | Not implemented |

## API

| Route | Who |
|---|---|
| `POST /api/orders` (header `Idempotency-Key`, required) | Customer |
| `GET /api/orders/:id` | The order's customer, restaurant, rider |
| `POST /api/orders/:id/status` | Depends on the change, see [ARCHITECTURE.md](./ARCHITECTURE.md#order-lifecycle) |
| `GET /api/orders/:id/track` (Server-Sent Events) | The order's customer, restaurant, rider |
| `POST /api/riders/:id/location` | That rider |
| `GET /api/riders/:id/offers` | That rider |
| `POST /api/riders/:id/offers/:offerId/accept` | That rider |
| `POST /api/payments/webhook` (header `X-Signature`) | Payment provider |
| `POST /api/support/ask` | Anyone who may see the order |
| `POST /api/eval/actors` | Open, only when `ENABLE_EVAL_ACTORS=true` |
| `GET /docs` | Open |

Beyond the brief:

| Route | Who |
|---|---|
| `GET /api/orders/:id/dispatch`: why each nearby rider was offered the order or skipped | The order's restaurant |
| `POST /api/orders/:id/dispatch`: search for a rider again | The order's restaurant |
| `GET /api/riders/:id/offers/stream`: hear about offers at once (SSE) | That rider |
| `GET /api/ops/metrics`: totals and dispatch times | Admin |

An admin may use every order and rider route. Bodies and responses are in `/docs`. Errors always
look like `{ "error": { "message": "...", "code": "..." } }`.

### Try it

Test users come from the evaluation hook, which returns ids and tokens:

```bash
BASE=http://localhost:4000
curl -s -X POST $BASE/api/eval/actors -H 'Content-Type: application/json' -d '{
  "riders": 10, "restaurants": 2, "customers": 5,
  "near": { "lat": 18.5204, "lng": 73.8567 }, "rider_capacity": 2 }'
```

Place an order with a customer token. Prices are integer paise and the server adds up the total:

```bash
curl -s -X POST $BASE/api/orders -H "Authorization: Bearer $CUSTOMER" \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: order-1' -d '{
  "restaurant_id": "'$RESTAURANT_ID'",
  "items": [{ "name": "Paneer thali", "quantity": 2, "price": 24900 }],
  "delivery_location": { "lat": 18.53, "lng": 73.87 } }'
```

Pay with a signed webhook. The signature is HMAC-SHA256 of `<t>.<raw body>`:

```bash
BODY='{"id":"evt-1","type":"payment.succeeded","data":{"order_id":"'$ORDER_ID'","amount":49800}}'
T=$(date +%s)
SIG=$(printf '%s.%s' "$T" "$BODY" | openssl dgst -sha256 -hmac "$PAYMENT_WEBHOOK_SECRET" | sed 's/^.* //')
curl -s -X POST $BASE/api/payments/webhook -H 'Content-Type: application/json' \
  -H "X-Signature: t=$T,v1=$SIG" -d "$BODY"
```

`npm run sign-webhook -- <order id> <amount>` prints the same kind of signed command.

Follow it live, then mark it ready with the restaurant token:

```bash
curl -N $BASE/api/orders/$ORDER_ID/track -H "Authorization: Bearer $CUSTOMER"
curl -s -X POST $BASE/api/orders/$ORDER_ID/status -H "Authorization: Bearer $RESTAURANT" \
  -H 'Content-Type: application/json' -d '{ "status": "READY" }'
```

## Run it locally

Needs Node.js 22.12 or later and Docker, which provides MongoDB as a replica set (required for
transactions) and Redis.

```bash
git clone https://github.com/Yash-kitcoek/Acciojob.git && cd Acciojob
npm install
docker compose up -d
cp .env.example .env     # then set JWT_SECRET and PAYMENT_WEBHOOK_SECRET
```

Run the three processes in separate terminals: `npm run dev:api`, `npm run dev:worker` and
`npm run dev:publisher`. Or set `DEMO_MODE=true` and `ENABLE_EVAL_ACTORS=true` in `.env` and run all of
them, with the demo site, on http://localhost:4000:

```bash
npm run build && npm start
```

[.env.example](./.env.example) lists every setting with placeholders. The important ones:

| Variable | Meaning |
|---|---|
| `PAYMENT_WEBHOOK_SECRET` | Signs payment webhooks. The app does not start without it |
| `ENABLE_EVAL_ACTORS` | `true` turns on `POST /api/eval/actors`, which hands out tokens |
| `DEMO_MODE` | `true` serves the site and `/api/demo` |
| `SUPPORT_AI_API_KEY` | Optional, a Gemini key by default. Without it, support answers are built from recorded data only |
| `ENABLE_BATCHING` | `true` may ask a rider up to 500 m farther than the nearest, to batch two orders. Off by default |
| `LOCATION_TTL_SECONDS`, `OFFER_TTL_SECONDS` | 60 and 30, as the brief requires |

`npm run db:seed` adds three fixed riders, a restaurant and an order. It deletes nothing and refuses a
database that is not on your computer. `npm run db:indexes` creates and lists the indexes, which every
process also does at startup. Finally, `npm run generate-tokens` prints matching tokens, including an admin. Only this script
creates admin tokens. Deployment is described in [DEPLOY_NOW.md](./DEPLOY_NOW.md).

## Tests

```bash
npm test
```

Last full run, 23 December 2026, against MongoDB 6 and Redis 7 in Docker: **159 of 159 passed** in 32
seconds. `npm run lint` and `npm run typecheck` also pass, with warnings treated as errors.

They cover 100 workers dispatching one order, 50 accepts of one offer, accept and expiry at the same
instant, expiry against cancel, a rider going offline while accepting, 20 deliveries of one payment, 100 identical order requests, every
role on every sensitive route, and Redis being unreachable. Redis was also really stopped while the
three processes ran: orders and payments kept working, `/health/ready` returned 503, and the waiting
order got its offer 1.5 seconds after Redis came back.

GitHub Actions runs the same checks on every push from a clean install, and scans the whole Git history
for secrets with Gitleaks.

### Simulation

`npm run simulate -- [orders] [riders] [seconds]` plays a rush hour over the public API and checks
from the outside that nothing is assigned twice. Riders accept every offer twice at once and ignore
about 3% of offers. For the simulator the brief suggests, run it with `200 100`.

Run on 23 December 2026 at the brief's pace, on commit `049c4ed` without local changes, with batching off, on one laptop with one process of each kind (Node.js 24,
MongoDB 6, Redis 7):

| Measure | Result |
|---|---|
| Orders created, paid and `READY` within the 120 s window | 300, 300, 300; the last at 112.5 s |
| Riders, slots per rider | 100, 2 |
| Delivered, still waiting | 300, 0 |
| Orders given to two riders | 0 |
| Riders over capacity | 0 |
| Slots left reserved, riders whose slots do not add up (server) | 0, 0 |
| Offers, left to expire on purpose | 312, 12 |
| Ready to first offer (server) | average 0.5 s, p95 1.0 s |
| Ready to accepted (rider asks once a second) | average 2.5 s, p50 1.3 s, p95 2.2 s, max 61 s (ignored by two riders in a row) |
| Requests, errors | 24,242 (127 per second), 0% |

With `ENABLE_BATCHING=true` the same run on commit `24db1f8` also delivered 300 of 300, with 81 batched offers and
no double assignments. Every order in the simulation goes to one address, so real numbers would be lower.

The raw output is in [docs/results](./docs/results). The simulator also reads the server's own safety
counters, so the result does not rest on what the simulated riders believe.

An earlier build of the same day, with CPU limits:

| Where | CPU | Delivered | Double assignments, over capacity |
|---|---|---|---|
| Laptop container, 512 MB | 0.5 | 300 of 300, p95 2.3 s | 0, 0 |
| Laptop container, 512 MB | 0.1 | Did not finish in 275 s | Not measured |
| Live site, Render free plan | 0.1 | 146 of 300, many requests timed out | 0, 0 |

The version before batching was run on the live free site with the full load too, on 23 December 2026 (simulator and
server both on commit `5d1eca0`). **It did not pass:**

| Measure, live free plan, 300 orders and 100 riders | Result |
|---|---|
| Orders the simulator saw created, paid, `READY` in 120 s | 180, 131, 93 |
| Delivered | 141 confirmed, 17 more delivered although the answer was lost |
| Ready to first offer (server) | p50 3.2 s, p95 22 s |
| Ready to accepted | p50 87 s, p95 153 s |
| Requests, errors | 7,478, 10.8%, nearly all timeouts and conflicts after a lost answer |
| Double assignments, over capacity, slot mismatches | 0, 0, 0 |

A run of the previous version (`adb6cc7`) an hour earlier gave much the same: 121 confirmed and 23 more. In this
run the riders also accepted 38 orders of earlier runs, which had been waiting without a search.

With a lighter load of 40 orders in 42 seconds and 20 riders, an earlier build of the same day delivered
40 of 40 there without errors: p50 2.9 s, p95 4.0 s, no slot mismatches.

A CPU profile shows why. At 119 requests per second the three processes were busy for 22% of one laptop core,
spread over the database driver, Express and Node.js without one expensive part. The free plan has 10% of a core.

Under overload the rules held, but orders waited. The free plan is too small for this load. The app
used about 150 MB of memory in the containers.

## AI usage log

| Date | Tool | Task | Verification | Outcome |
|---|---|---|---|---|
| 21 Dec 2026 | Kiro AI | First scaffold, geospatial query, assignment transaction | See commit `foundation built` | Mostly replaced later |
| 22 Dec 2026 | Claude Code | Dispatch retry, order lifecycle, tracking, demo site, deployment | Automated tests, browser and live checks | Pending author review |
| 23 Dec 2026 | Claude Code | Load profiling, shared offer reads, token-check fix, free AI provider | Automated tests, CPU-capped containers, live questions | Pending author review |
| 23 Dec 2026 | Claude Code | Upgrade Mongoose, Zod, BullMQ and Vitest; `npm audit` went from 17 to 0 findings | Automated tests, 200-order simulation | Pending author review |
| 23 Dec 2026 | Claude Code | Hardening: required keys, role tests, Redis outage, AI claim checks, audit trail, limits, metrics | Automated tests, a real Redis outage, 300-order simulation | Pending author review |
| 23 Dec 2026 | Claude Code | Reliability: offline riders, server-clock presence, tracking recovery, AI facts, slot ledger, wake-up, CI | Failing test first for each defect, real Redis outage, 300-order simulation | Pending author review |
| 23 Dec 2026 | Claude Code | Third audit: old and missing positions, strict 60-second rule on accept, assignment checks, demo cleanup, settings checks, simulator timing | Failing test first for each defect, 300-order simulation | Pending author review |
| 23 Dec 2026 | Claude Code | Fourth audit: orders stranded after an hour, repeated GPS times, online check on accept, run-only simulator numbers, metrics | Failing test first for each defect, CPU profile, 300-order simulation | Pending author review |
| 23 Dec 2026 | Claude Code | Batching two orders on one route | Tests for each condition and for parallel dispatch, 300-order simulation | Pending author review |
| 22 Dec 2026 | Claude Code | Rebuild to the official brief: payments, offers, SSE, AI support, OpenAPI, simulator, docs | Automated tests, simulation, browser check | Pending author review |

## Known limitations

- AI answers took 2 to 9 seconds on 23 December and use Gemini's free tier, which has usage limits. When it fails, answers come from recorded data.
- With `ENABLE_BATCHING=true`, for the second of two batched orders the ETA leaves out the first stop, at most 1 km.
- The ETA uses straight lines at 20 km/h, not roads or traffic. It is labelled approximate.
- Item prices come from the request, because the brief defines no menu.
- Support answers are fixed English sentences chosen by the AI, so they are never wrong about the order but less conversational, and a question in Hindi is answered in English.
- A phone whose clock is over 60 seconds slow counts as offline, unless it sends no timestamp. The server cannot tell it from an old position.
- The live site on the free plan cannot handle 100 riders asking for offers every second; 0.5 CPU can.
- The simulation is a short burst, not a sustained 50,000-order day.
- There is no login; tokens come from the evaluation hook, the demo site or the token script.

## Author

Yash, [@Yash-kitcoek](https://github.com/Yash-kitcoek). Built for India AI Open, Round 2, Backend.
