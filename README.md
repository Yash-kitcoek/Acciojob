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
| Rider location, offline after 60 seconds | Implemented and tested |
| Queue-driven dispatch with 30-second offers | Implemented and tested |
| Live tracking (SSE) with ETA | Implemented and tested |
| AI support with server-checked lookups and claims, delay classification | Implemented and tested, also live with Gemini |
| OpenAPI at `/docs`, evaluation hook, simulator | Implemented and tested |
| Dispatch audit trail: why each rider was offered an order or passed over | Implemented and tested |
| Rate limits (bonus) | Implemented and tested |
| Rider offer notifications (SSE) | Implemented and tested |
| Operations metrics and page | Implemented and tested |
| Full 300-order load on the live site | Partly: works with 0.5 CPU, not on the free plan's 0.1 |
| Batching two orders, surge-aware assignment (bonus) | Not implemented |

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
| `LOCATION_TTL_SECONDS`, `OFFER_TTL_SECONDS` | 60 and 30, as the brief requires |

`npm run db:seed` replaces the riders, restaurants and orders in your local database with fixed demo
data, and `npm run generate-tokens` prints matching tokens, including an admin. Only this script
creates admin tokens. Deployment is described in [DEPLOY_NOW.md](./DEPLOY_NOW.md).

## Tests

```bash
npm test
```

Last full run, 23 December 2026, against MongoDB 6 and Redis 7 in Docker: **116 of 116 passed** in 25
seconds. `npm run lint` and `npm run typecheck` also pass, with warnings treated as errors.

They cover 100 workers dispatching one order, 50 accepts of one offer, accept and expiry at the same
instant, expiry against cancel, 20 deliveries of one payment, 100 identical order requests, every
role on every sensitive route, and Redis being unreachable. Redis was also really stopped while the
three processes ran: orders and payments kept working, `/health/ready` returned 503, and the waiting
order got its offer 0.7 seconds after Redis came back.

### Simulation

`npm run simulate -- [orders] [riders] [seconds]` plays a rush hour over the public API and checks
from the outside that nothing is assigned twice. Riders accept every offer twice at once and ignore
about 3% of offers. For the simulator the brief suggests, run it with `200 100`.

Run on 23 December 2026 at the brief's pace, on one laptop with one process of each kind (Node.js 24,
MongoDB 6, Redis 7):

| Measure | Result |
|---|---|
| Orders, riders, slots per rider | 300 in 122 s, 100, 2 |
| Delivered, still waiting | 300, 0 |
| Orders given to two riders | 0 |
| Riders over capacity | 0 |
| Slots left reserved | 0 |
| Offers, left to expire on purpose | 308, 8 |
| Ready to first offer (server) | average 0.5 s, p95 1.0 s |
| Ready to accepted (rider asks once a second) | average 2.1 s, p50 1.4 s, p95 2.1 s, max 32 s |
| Requests, errors | 21,663, 0% |

An earlier build of the same day, with CPU limits:

| Where | CPU | Delivered | Double assignments, over capacity |
|---|---|---|---|
| Laptop container, 512 MB | 0.5 | 300 of 300, p95 2.3 s | 0, 0 |
| Laptop container, 512 MB | 0.1 | Did not finish in 275 s | Not measured |
| Live site, Render free plan | 0.1 | 146 of 300, many requests timed out | 0, 0 |

On 23 December, after a token-checking fix that saved about 15% of CPU, the live free site delivered 40 of
40 orders with 20 riders in 60 seconds, without errors (p50 2.8 s).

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
| 22 Dec 2026 | Claude Code | Rebuild to the official brief: payments, offers, SSE, AI support, OpenAPI, simulator, docs | Automated tests, simulation, browser check | Pending author review |

## Known limitations

- AI answers took 3 to 13 seconds on 23 December and use Gemini's free tier, which has usage limits. When it fails, answers come from recorded data.
- The ETA uses straight lines at 20 km/h, not roads or traffic. It is labelled approximate.
- Item prices come from the request, because the brief defines no menu.
- The check on AI replies knows common claims about time, rider, status and cause. It cannot catch every possible wording, so the `delay` field and tracking stay the reliable source.
- The live site on the free plan cannot handle 100 riders asking for offers every second; 0.5 CPU can.
- The simulation is a short burst, not a sustained 50,000-order day.
- There is no login; tokens come from the evaluation hook, the demo site or the token script.

## Author

Yash, [@Yash-kitcoek](https://github.com/Yash-kitcoek). Built for India AI Open, Round 2, Backend.
