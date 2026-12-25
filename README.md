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

## How it works

```mermaid
flowchart LR
  U[Customer, restaurant, rider] -->|HTTPS, JWT| API[API]
  P[Payment provider] -->|signed webhook| API
  API <-->|orders, outbox| M[(MongoDB)]
  M --> PUB[Outbox publisher]
  PUB -->|jobs| R[(Redis, BullMQ)]
  R --> W[Dispatch worker]
  W -->|reserve slot, create offer| M
  API ==>|live tracking, SSE| U
  API -->|lookups| AI[AI provider]
```

TypeScript, Node.js 22, Express, MongoDB (replica set), Redis with BullMQ, Zod, Vitest, Docker, GitHub Actions, Render.

- **Roles**: customer, restaurant, rider and admin, from a signed JWT. Each sees and changes only its own orders.
- **Order**: `PLACED` > `ACCEPTED` (verified payment only) > `READY` > `PICKED_UP` > `DELIVERED`. Customers may cancel
  before `READY`, restaurants before pickup. Any other move returns 409.
- **Idempotency**: `Idempotency-Key` is required. The key and the order are saved in one transaction, so a repeated request
  returns the first order; the same key with another body returns 409.
- **Payment**: the webhook checks an HMAC-SHA256 over the exact bytes received and a timestamp at most 5 minutes old. Each event
  id counts once, and the amount must match the order.
- **Who gets the offer**: the nearest rider within 3 km (growing to 10 km) who is online, sent a position less than 60
  seconds old, has a free slot and was not asked before. The reservation checks all of this again in its transaction.
- **30 seconds**: after that an accept returns 409, the slot is freed and the next rider is asked. The deadline is in the
  database and is compared with the server's clock.
- **No double assignment**: unique indexes allow one open offer and one assignment per order. Creating an offer takes the
  rider's slot, so open offers count towards the limit.
- **Tracking**: Server-Sent Events carry the complete state after every change. The ETA is straight-line distance at
  20 km/h plus 3 minutes.
- **AI support**: the AI looks up the order with four read-only tools and picks facts; the server writes the sentences. It
  cannot invent a status. Without a provider, answers come from the same records. The workflow has two stages of one
  request each, and each may retry once after a 5xx, so a question costs two provider requests normally and four at most.
- **Delay reasons**: fixed rules over recorded data. [/ops.html](https://tomato-live-dispatch.onrender.com/ops.html)
  shows how many unfinished orders each reason holds up.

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
| Operations page and metrics: delay reasons, dispatch times, a check that every reserved slot adds up | Implemented and tested |
| Full 300-order load on the live site | Partly: works with 0.5 CPU, not on the free plan's 0.1 |
| Batching two orders on one route to one rider (bonus) | Optional route-batching implementation is retained in the repository but disabled in the evaluation configuration. The submitted dispatch configuration prioritises strict nearest-eligible-rider selection. Mandatory dispatch correctness takes priority over optional route optimisation |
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
| `GET /api/ops/metrics`: totals, dispatch times, delay reasons | Admin; the same totals are public on the demo site |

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

In production each process can also run alone: `npm run start:api`, `start:worker` and `start:publisher`.

[.env.example](./.env.example) lists every setting with placeholders. The important ones:

| Variable | Meaning |
|---|---|
| `PAYMENT_WEBHOOK_SECRET` | Signs payment webhooks. The app does not start without it |
| `ENABLE_EVAL_ACTORS` | `true` turns on `POST /api/eval/actors`, which hands out tokens |
| `DEMO_MODE` | `true` serves the site and `/api/demo` |
| `SUPPORT_AI_API_KEY` | Optional, a Gemini key by default. Without it, support answers are built from recorded data only |
| `ENABLE_BATCHING` | `true` may ask a rider up to 500 m farther than the nearest, to batch two orders. Off by default |
| `LOCATION_TTL_SECONDS`, `OFFER_TTL_SECONDS` | 60 and 30, as the brief requires |

`npm run check-config` lists every setting as set, default, missing or different from the brief, without showing a secret.

`npm run db:seed` adds three fixed riders, a restaurant and an order. It deletes nothing and refuses a
database that is not on your computer. `npm run db:indexes` creates and lists the indexes, which every
process also does at startup. Finally, `npm run generate-tokens` prints matching tokens, including an admin. Only this script
creates admin tokens. Deployment is described in [DEPLOY_NOW.md](./DEPLOY_NOW.md).

## Tests

```bash
npm test
```

Last full run, 24 December 2026, against MongoDB 6 and Redis 7 in Docker: **168 of 168 passed** in 32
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

#### Local results

Run on 24 December 2026 at the brief's pace, from a clean clone of commit `a48cfeb`, on one laptop with one process of
each kind (Node.js 24, MongoDB 6, Redis 7), batching off:

| Measure | Result |
|---|---|
| Orders created, paid and `READY` within the 120 s window | 300, 300, 300; the last at 112.5 s |
| Riders, slots per rider | 100, 2 |
| Delivered, still waiting | 300, 0 |
| Orders given to two riders, riders over capacity | 0, 0 |
| Slots left reserved, riders whose slots do not add up (server) | 0, 0 |
| Offers, left to expire on purpose | 309, 9 |
| Ready to first offer (server) | average 0.5 s, p50 0.5 s, p95 1.0 s |
| Ready to accepted (rider asks once a second) | average 2.2 s, p50 1.3 s, p95 2.0 s, max 62 s (ignored by two riders in a row) |
| Dispatch job (server log) | waits p95 2 ms in the queue, runs p95 69 ms |
| API answers | average 23 ms, p50 18 ms, p95 61 ms; creating an order p50 30 ms, p95 52 ms |
| Requests, errors, timeouts | 19,626 (129 per second), 0, 0 |

An earlier run of the same commit that day also delivered 300 of 300 without a safety violation, but 4 of 14,171
requests failed and some answers took seconds. Windows logged 473 hardware errors (PCI Express) during that run and none
in the run above, so the laptop is the likely cause; that is not proven. Its output is kept in
`local-300-orders-disturbed.json`. The run with 200 orders and 100 riders before it delivered 200 of 200 with no
errors, but one stall of 20 seconds.

With `ENABLE_BATCHING=true` the same run on commit `24db1f8` also delivered 300 of 300, with 81 batched offers and
no double assignments. Every order in the simulation goes to one address, so real numbers would be lower.

The raw output is in [docs/results](./docs/results). The simulator also reads the server's own safety
counters, so the result does not rest on what the simulated riders believe.

A build of 23 December, with CPU limits:

| Where | CPU | Delivered | Double assignments, over capacity |
|---|---|---|---|
| Laptop container, 512 MB | 0.5 | 300 of 300, p95 2.3 s | 0, 0 |
| Laptop container, 512 MB | 0.1 | Did not finish in 275 s | Not measured |
| Live site, Render free plan | 0.1 | 146 of 300, many requests timed out | 0, 0 |

#### Live results

The full load was run on the live free site on 23 December 2026 (simulator and server both on commit `5d1eca0`).
**It did not pass.** It was not repeated with later versions, whose dispatch path is the same:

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
Details are in [ARCHITECTURE.md](./ARCHITECTURE.md#deployment-and-capacity). Render's `0.5c-512mb` plan costs $7 a
month (checked on 24 December 2026) and has the CPU that passed locally; it was not tried on Render.

Under overload the rules held, but orders waited. The free plan is too small for this load. The app
used about 150 MB of memory in the containers.

## AI usage log

Claude Code (Anthropic) wrote nearly all of the code, tests and documents. Kiro AI made the first scaffold. Yash, the
author, chose the problem, gave the requirements and audits, made the decisions named below, ran the deployment and
accounts, and reviewed the main files: offers, orders, payments and rider location. The other files were tested but
not reviewed line by line. Commits written with Claude Code say so.

| Date | Asked for | What the AI made | Accepted, rejected or corrected | How it was tested |
|---|---|---|---|---|
| 21 to 22 Dec | First scaffold (Kiro AI, before Claude Code) | Project structure, geospatial query, assignment transaction | Mostly replaced later. Its environment variable names did not match the code, and its test tokens were refused by the API | Commit `c98999a`, then the tests that replaced it |
| 22 Dec | Follow the official brief | Payments webhook, 30-second offers, SSE tracking, AI support, OpenAPI, evaluation hook, simulator, demo site | Accepted. An earlier guessed specification was thrown away for the official one | Integration and race tests, simulation, browser |
| 23 Dec | Make it work on the free plan | One shared read of open offers, a cheaper token check, the daily AI limit | Accepted. The author decided against a paid plan, so the full live load still fails | CPU profiles, containers limited to 0.5 and 0.1 CPU |
| 23 Dec | AI answers that never invent a status | A first version let the AI write and searched its text for false claims | **Rejected**: a false sentence about a rider's position passed. Now the AI only picks facts and the server writes | A stand-in provider in the tests, live questions |
| 23 Dec | Audits for bugs and missing cases | About 25 fixes, among them: a seed script that deleted data, orders forgotten after an hour, old positions that brought riders back online, slots that could leak | Accepted. Claude Code first let a silent rider still accept an offer; the author asked for the strict 60-second rule | A failing test first for most fixes, a real Redis outage |
| 23 Dec | Bonus: two orders on one route | Batching, asking a rider up to 500 m farther than the nearest | Built and tested, then **switched off by the author**, because the brief asks for the nearest rider | Tests with it on and off, simulation |
| 24 Dec | Delay reasons for operations, settings, documents | The breakdown on the operations page, the settings report, this log | Accepted. The author decided that the totals are public like the rest of that page | Tests, simulation, live check |
| 24 to 25 Dec | AI answers fell back on the live site; a last review of code and documents | At most two AI stages, one retry after a 5xx, more tests, corrected documents | The first fix, also retrying after a 429, was **replaced** the same day: a live burst showed that the limit lasts longer than the retry. The review asked to fix the API document's `timestamp`, which was already optional; it only got a test | Failing tests first, live questions before and after |

One mistake is visible in the history: Claude Code pushed `449a474` with a failing test and fixed the test in the next
commit.

## Known limitations

- AI answers took 2 to 9 seconds on 23 December and use Gemini's free tier, which has a limit per minute. After several quick questions, answers come from recorded data (`source: recorded_data`) until the minute has passed.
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
