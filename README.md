# Tomato Live

[![CI](https://github.com/Yash-kitcoek/Acciojob/actions/workflows/ci.yml/badge.svg)](https://github.com/Yash-kitcoek/Acciojob/actions/workflows/ci.yml)

Order dispatch and live tracking backend for a food delivery service with 50,000 orders a day in one city.
When food is ready, the nearest available rider is offered the order and has 30 seconds to accept. No order goes
to two riders, no rider carries more than they can, and customers follow the delivery live with an ETA.

Built for India AI Open, Round 2, Software Engineer (Backend), Build.

| | |
|---|---|
| Live site | https://tomato-live-dispatch.onrender.com (free plan: the first visit after 15 idle minutes takes about a minute) |
| API docs (OpenAPI) | https://tomato-live-dispatch.onrender.com/docs |
| Operations page | https://tomato-live-dispatch.onrender.com/ops.html |
| Design, data model, trade-offs | [ARCHITECTURE.md](./ARCHITECTURE.md) |
| Every requirement with its code and test | [SPEC.md](./SPEC.md) |

**Contents**: [See it in two minutes](#see-it-in-two-minutes) · [Feature status](#feature-status) ·
[How it works](#how-it-works) · [Three hard questions](#three-hard-questions) · [API](#api) ·
[Test logins](#test-logins) · [Try the API](#try-the-api) · [Setup](#setup) · [Tests](#tests) ·
[Load results](#load-results) · [AI usage log](#ai-usage-log) · [Known limitations](#known-limitations) ·
[What comes next](#what-comes-next)

## See it in two minutes

Open the [live site](https://tomato-live-dispatch.onrender.com). No login is needed; you play every part.

1. Place an order, pay for it and mark it ready. The nearest rider gets an offer.
2. Do nothing for 30 seconds: the offer expires and the next rider is asked. Or accept it.
3. Watch the rider move and the ETA change until the order is delivered.
4. Ask "Where is my order?" and "Why is it late?".
5. Press **Run the race test**, which tries to get one order accepted more than once.

## Feature status

| ID | Requirement | Status | Main code in `src/` | Tests in `tests/` |
|---|---|---|---|---|
| M1 | JWT roles (customer, restaurant, rider, admin), validation, one error format | Done | `middleware/` | `authorization`, `docs` |
| M2 | Order state machine with cancellation rules, idempotent creation | Done | `modules/orders/` | `orders` |
| M3 | Rider pings stored efficiently, offline after 60 silent seconds | Done | `modules/riders/` | `riders` |
| M4 | Queue-driven dispatch to the nearest rider, 30-second offers, safe in parallel | Done; the full load fails on the free hosting plan, see [Load results](#load-results) | `modules/dispatch/`, `events/` | `dispatch`, `offers`, `redis-outage` |
| M5 | Live tracking over Server-Sent Events, with an ETA that updates | Done | `modules/tracking/` | `tracking` |
| M6 | Signed payment webhook, forged and replayed events refused | Done | `modules/payments/` | `payments` |
| M7 | AI support through tool calls, delay reasons for operations | Done | `modules/support/`, `modules/ops/` | `support`, `delay-reasons` |
| G1 | Integration tests for dispatch races | Done | | `concurrency/offers` |
| G2 | Simulator: 200 orders and 100 moving riders | Done | `scripts/simulate.ts` | |
| Bonus | Rate limiting | Done, working live | `middleware/rate-limit.ts` | `limits` |
| Bonus | Batching two orders on one route | Built but disabled | `modules/dispatch/batching.ts` | `batching` |
| Bonus | Surge-aware assignment | Not built | | |

Beyond the brief: an audit trail that explains why each rider was asked or passed over, live offer notifications for
riders, an operations page, and a check that every reserved slot adds up.

**Batching**: the optional route-batching implementation is retained in the repository but disabled in the evaluation
configuration. The submitted dispatch configuration prioritises strict nearest-eligible-rider selection. Mandatory
dispatch correctness takes priority over optional route optimisation.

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

**Stack**: TypeScript, Node.js 22, Express, MongoDB (replica set), Redis with BullMQ, Zod, Vitest, Docker, GitHub
Actions, Render.

One order, step by step:

1. **Create.** The customer sends the order with an `Idempotency-Key`. The key and the order are saved in one
   transaction, so a repeated request returns the first order. The same key with another body returns 409.
2. **Pay.** The webhook checks an HMAC-SHA256 over the exact bytes received and a timestamp at most 5 minutes old. Each event
   id counts once and the amount must match. Only this can move an order to `ACCEPTED`.
3. **Ready.** The restaurant marks the food ready. In the same transaction the server saves the wish "find a rider"
   (the outbox), so neither can be lost without the other. The request ends here; dispatch never runs inside it.
4. **Offer.** A worker takes the job from the queue and finds the nearest rider within 3 km, growing to 10 km, who is
   online, sent a position less than 60 seconds old, has a free slot and was not asked before. It reserves the slot and
   creates the offer in one transaction, which checks the rider again.
5. **Accept or expire.** After 30 seconds an accept returns 409, the slot is freed and the next rider is asked.
6. **Track.** The customer's open connection gets the complete state after every change: status, rider position and ETA.
   The ETA is straight-line distance at 20 km/h plus 3 minutes.

```text
PLACED > ACCEPTED > READY > PICKED_UP > DELIVERED
   customers may cancel before READY, restaurants before PICKED_UP; any other move returns 409
```

**AI support.** The AI looks up the order with four read-only tools (`get_order_details`, `get_order_tracking`,
`get_dispatch_status`, `classify_delay_reason`) and then picks facts from a fixed list. The server writes the sentences from
the database, so the AI cannot invent a status. If the AI is not available, the server picks the facts itself and the answer says
`"source": "recorded_data"` instead of `"ai"`. The workflow has two stages of one request each, and each may retry once
after a 5xx, so a question costs two provider requests normally and four at most.

**Delay reasons** come from fixed rules over recorded data, never from the AI. The operations page shows how many
unfinished orders each reason holds up.

## Three hard questions

**How is double assignment prevented?** By the database, not by hoping that workers take turns. A unique index allows one open offer
per order and another allows one assignment per order. An accept changes the offer, the order and the assignment in one
transaction, so of 50 accepts at once, one wins. Capacity works the same way: creating an offer takes a slot with one conditional
update that cannot go below zero, so open offers count towards the limit.
Code: [offer.service.ts](./src/modules/dispatch/offer.service.ts). Proof: [offers.test.ts](./tests/concurrency/offers.test.ts).

**What if a rider accepts after the timeout?** The deadline is stored in the database and compared with the server's
clock, so a late accept gets 409 `OFFER_EXPIRED` even if the expiry job has not run yet. The slot is given back once and
the order goes to the next rider, never back to the first. A restart loses no deadline, because there are no timers in memory.

**How do location writes scale?** Each ping overwrites one small document and no history is kept, so data does not grow
with pings. 100 riders make 20 writes a second; 10,000 would make 2,000 (calculated, not measured). Position,
freshness and free slots live in one document, so search and reservation cannot disagree. The next steps would be batched writes, sharding by city, then
Redis GEO for the search only. More in [ARCHITECTURE.md](./ARCHITECTURE.md#locations).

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

### Test logins

There are no passwords. Every user is a signed token (JWT), valid for 24 hours, sent as `Authorization: Bearer <token>`.

| You need | Get it from |
|---|---|
| Customers, restaurants, riders | `POST /api/eval/actors`, open on the live site. Riders start online near the given point |
| To click instead of calling the API | The [live site](https://tomato-live-dispatch.onrender.com), which logs you in by itself |
| Admin | `npm run generate-tokens`, on your own installation only. No public route hands out admin tokens |

### Try the API

These commands play one order from start to finish. Run them in one Bash terminal with Node.js installed.
`PAYMENT_WEBHOOK_SECRET` must be the server's value; for the live site it is the test secret from the brief.
Open the live site in a browser first, because the free plan needs about a minute to wake up.

Test users:

```bash
export BASE=https://tomato-live-dispatch.onrender.com   # or http://localhost:4000
json() { node -pe "JSON.parse(require('fs').readFileSync(0)).$1"; }

ACTORS=$(curl -s -X POST $BASE/api/eval/actors -H 'Content-Type: application/json' -d '{
  "riders": 1, "restaurants": 1, "customers": 1,
  "near": { "lat": 18.5204, "lng": 73.8567 }, "rider_capacity": 2 }')
CUSTOMER=$(echo "$ACTORS" | json 'customers[0].token')
RESTAURANT=$(echo "$ACTORS" | json 'restaurants[0].token')
RESTAURANT_ID=$(echo "$ACTORS" | json 'restaurants[0].id')
RIDER=$(echo "$ACTORS" | json 'riders[0].token')
RIDER_ID=$(echo "$ACTORS" | json 'riders[0].id')
```

Place an order. Prices are integer paise and the server adds up the total:

```bash
ORDER_ID=$(curl -s -X POST $BASE/api/orders -H "Authorization: Bearer $CUSTOMER" \
  -H 'Content-Type: application/json' -H "Idempotency-Key: order-$(date +%s)" -d '{
  "restaurant_id": "'$RESTAURANT_ID'",
  "items": [{ "name": "Paneer thali", "quantity": 2, "price": 24900 }],
  "delivery_location": { "lat": 18.53, "lng": 73.87 } }' | json id)
```

Pay with a signed webhook. The signature is HMAC-SHA256 of `<t>.<raw body>`:

```bash
BODY='{"id":"evt-'$ORDER_ID'","type":"payment.succeeded","data":{"order_id":"'$ORDER_ID'","amount":49800}}'
T=$(date +%s)
SIG=$(printf '%s.%s' "$T" "$BODY" | openssl dgst -sha256 -hmac "$PAYMENT_WEBHOOK_SECRET" | sed 's/^.* //')
curl -s -X POST $BASE/api/payments/webhook -H 'Content-Type: application/json' \
  -H "X-Signature: t=$T,v1=$SIG" -d "$BODY"
```

Send the rider's position, mark the food ready, then read and accept the offer:

```bash
curl -s -X POST $BASE/api/riders/$RIDER_ID/location -H "Authorization: Bearer $RIDER" \
  -H 'Content-Type: application/json' -d '{ "lat": 18.5204, "lng": 73.8567 }'
curl -s -X POST $BASE/api/orders/$ORDER_ID/status -H "Authorization: Bearer $RESTAURANT" \
  -H 'Content-Type: application/json' -d '{ "status": "READY" }'
sleep 5   # the worker finds the rider in the background
OFFER_ID=$(curl -s $BASE/api/riders/$RIDER_ID/offers -H "Authorization: Bearer $RIDER" | json 'offers[0].offer_id')
curl -s -X POST $BASE/api/riders/$RIDER_ID/offers/$OFFER_ID/accept -H "Authorization: Bearer $RIDER"
```

Ask the AI, then follow the order live (stop with Ctrl+C):

```bash
curl -s -X POST $BASE/api/support/ask -H "Authorization: Bearer $CUSTOMER" \
  -H 'Content-Type: application/json' -d '{ "order_id": "'$ORDER_ID'", "question": "Where is my order?" }'
curl -N $BASE/api/orders/$ORDER_ID/track -H "Authorization: Bearer $CUSTOMER"
```

## Setup

You need Git, Node.js 22.12 or later and Docker. Docker provides MongoDB as a replica set, which transactions
require, and Redis.

```bash
git clone https://github.com/Yash-kitcoek/Acciojob.git && cd Acciojob
npm install
docker compose up -d
cp .env.example .env
```

In `.env`, set `JWT_SECRET` (at least 32 characters) and `PAYMENT_WEBHOOK_SECRET` (at least 16). For the demo site and test users, also set
`DEMO_MODE=true` and `ENABLE_EVAL_ACTORS=true`. Then start everything on http://localhost:4000:

```bash
npm run build && npm start
```

For development, run the three processes in separate terminals: `npm run dev:api`, `npm run dev:worker` and
`npm run dev:publisher`. In production each can also run alone: `npm run start:api`, `start:worker` and `start:publisher`.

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

Last full run, 25 December 2026, from a clean clone against MongoDB 6 and Redis 7 in Docker: **170 of 170 passed** in 46
seconds. `npm run lint` and `npm run typecheck` also pass, with warnings treated as errors.

They cover 100 workers dispatching one order, 50 accepts of one offer, accept and expiry at the same
instant, expiry against cancel, a rider going offline while accepting, 20 deliveries of one payment, 100 identical order requests, every
role on every sensitive route, and Redis being unreachable. Redis was also really stopped while the
three processes ran: orders and payments kept working, `/health/ready` returned 503, and the waiting
order got its offer 1.5 seconds after Redis came back.

GitHub Actions runs the same checks on every push from a clean install, and scans the whole Git history
for secrets with Gitleaks.

## Load results

`npm run simulate -- [orders] [riders] [seconds]` plays a rush hour over the public API and checks
from the outside that nothing is assigned twice. Riders accept every offer twice at once and ignore
about 3% of offers. For the simulator the brief suggests, run it with `200 100`.

| Environment | Orders | Riders | Result |
|---|---:|---:|---|
| Laptop, no CPU limit | 300 | 100 | **Passed**, 25 December 2026, commit `960bcd4` |
| Laptop, no CPU limit | 200 | 100 | **Passed**, 25 December 2026, commit `960bcd4` |
| Laptop container, 0.5 CPU, 512 MB | 300 | 100 | **Passed**, 25 December 2026, commit `960bcd4` |
| Render free plan, 0.1 CPU | 300 | 100 | **Failed**, 23 December 2026, commit `5d1eca0`; not repeated since |
| Render paid plan, 0.5 CPU | 300 | 100 | **Not verified** |

Passed means: every order created, paid and `READY` inside the 120 seconds and later delivered, no request failed, and
no safety check was broken. Local results say nothing certain about the live site.

### Local benchmark

One after another from a clean clone on one laptop (AMD Ryzen 7 7435HS, 16 threads, 16 GB; simulator on Node.js 24), with
MongoDB 6.0.28 and Redis 7.4 in Docker and batching disabled. Later commits up to this text change only documents. In the
container, the API, worker and publisher together had 0.5 CPU and ran on Node.js 22, as on Render; the databases and
the simulator had no limit.

| Measure | 300 orders | 200 orders | 300 orders, 0.5 CPU |
|---|---|---|---|
| Riders, slots per rider | 100, 2 | 100, 2 | 100, 2 |
| Created, paid, `READY` within 120 s | 300, 300, 300 | 200, 200, 200 | 300, 300, 300 |
| Accepted, delivered, still waiting | 300, 300, 0 | 200, 200, 0 | 300, 300, 0 |
| Orders with two riders, riders over capacity | 0, 0 | 0, 0 | 0, 0 |
| Slots left reserved, slot mismatches (server) | 0, 0 | 0, 0 | 0, 0 |
| Offers, left to expire on purpose | 312, 12 | 205, 5 | 314, 14 |
| Ready to first offer (server), p50, p95 | 0.5 s, 1.0 s | 0.5 s, 1.0 s | 0.5 s, 1.0 s |
| Ready to accepted, p50, p95, max | 1.3 s, 2.2 s, 62 s | 1.3 s, 2.0 s, 32 s | 1.4 s, 2.6 s, 33 s |
| Dispatch job (server log), p95 | waits 3 ms, runs 103 ms | Not measured | waits 34 ms, runs 292 ms |
| API answers, p50, p95 | 17 ms, 47 ms | 18 ms, 43 ms | 19 ms, 106 ms |
| Creating an order, p50, p95 | 30 ms, 54 ms | 27 ms, 37 ms | 33 ms, 253 ms |
| Requests, per second | 20,178, 130 | 19,013, 125 | 20,470, 125 |
| Errors, timeouts | 0, 0 | 0, 0 | 0, 0 |

The longest waits are orders whose riders ignored the offer for 30 seconds, once or twice in a row. Riders ask for
offers once a second.

To repeat it, start the app with `DEMO_MODE=true` and `ENABLE_EVAL_ACTORS=true`, then run
`npm run simulate -- 300 100 120` with the same `PAYMENT_WEBHOOK_SECRET`. The raw output is in [docs/results](./docs/results).
Everything in it is about the orders and riders of that run, except `wholeServer`, which holds the server's own safety counters.

Not every earlier run was clean. One on 24 December (commit `a48cfeb`) delivered 300 of 300 without a safety violation, but 4 of
14,171 requests failed and some answers took seconds. Windows logged 473 hardware errors (PCI Express) during
that run and none during the runs above, so the laptop is the likely cause; that is not proven. Its output is `local-300-orders-disturbed.json`.

With `ENABLE_BATCHING=true`, a run on commit `24db1f8` also delivered 300 of 300, with 81 batched offers and no double
assignments. Every order in the simulation goes to one address, so real numbers would be lower.

### Live Render benchmark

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

### Unverified deployment configurations

- **Render's paid `0.5c-512mb` plan**, $7 a month (checked on 24 December 2026), was never tried. The local container had the same
  CPU limit, but a faster processor and databases on the same machine. It suggests the plan is enough; it does not prove it.
- **The current version under full load on the live site** was not tested. The numbers above are from 23 December.

### Known performance limitations

- The free plan is too small for the full load. The rules held under overload, but orders waited. A laptop container
  with the same 0.1 CPU did not finish within 275 s either (23 December).
- A CPU profile shows why. At 119 requests per second the three processes were busy for 22% of one laptop core, spread over
  the database driver, Express and Node.js without one expensive part. The free plan has 10% of a core. Details are in
  [ARCHITECTURE.md](./ARCHITECTURE.md#deployment-and-capacity).
- The simulation is a two-minute burst, not a sustained 50,000-order day.
- Memory was not a limit: at most about 180 MB of 512 MB in the container.

## AI usage log

**What Yash did.** Set the requirements and priorities, ran several rounds of audits, and made the engineering decisions: a
strict 60-second offline rule with no exception for open offers, nearest rider before route batching, no surge pricing,
public delay totals, and staying on the free plan with its limits stated openly. Ran the accounts, secrets and deployment
(Render, MongoDB Atlas, Gemini), and reviewed offers, orders, payments and rider location. The other files were tested but
not reviewed line by line.

**What AI did.** Kiro AI made the first scaffold, most of which was replaced later. Claude Code (Anthropic) wrote most of the
code, tests and documents to those requirements, and did the debugging, edge cases and load tests. Commits written with
Claude Code say so.

**How it was checked.** 170 automated tests, race tests among them, a 300-order simulator, and scripted checks on the live site.

| Date | Asked for | What the AI made | Accepted, rejected or corrected | How it was tested |
|---|---|---|---|---|
| 21 to 22 Dec | First scaffold (Kiro AI, before Claude Code) | Project structure, geospatial query, assignment transaction | Mostly replaced later. Its environment variable names did not match the code, and its test tokens were refused by the API | Commit `c98999a`, then the tests that replaced it |
| 22 Dec | Follow the official brief | Payments webhook, 30-second offers, SSE tracking, AI support, OpenAPI, evaluation hook, simulator, demo site | Accepted. An earlier guessed specification was thrown away for the official one | Integration and race tests, simulation, browser |
| 23 Dec | Make it work on the free plan | One shared read of open offers, a cheaper token check, the daily AI limit | Accepted. The author decided against a paid plan, so the full live load still fails | CPU profiles, containers limited to 0.5 and 0.1 CPU |
| 23 Dec | AI answers that never invent a status | A first version let the AI write and searched its text for false claims | **Rejected**: a false sentence about a rider's position passed. Now the AI only picks facts and the server writes | A stand-in provider in the tests, live questions |
| 23 Dec | Audits for bugs and missing cases | About 25 fixes, among them: a seed script that deleted data, orders forgotten after an hour, old positions that brought riders back online, slots that could leak | Accepted. Claude Code first let a silent rider still accept an offer; the author asked for the strict 60-second rule | A failing test first for most fixes, a real Redis outage |
| 23 Dec | Bonus: two orders on one route | Batching, asking a rider up to 500 m farther than the nearest | Built and tested, then **switched off by the author**, because the brief asks for the nearest rider | Tests with it on and off, simulation |
| 24 Dec | Delay reasons for operations, settings, documents | The breakdown on the operations page, the settings report, this log | Accepted. The author decided that the totals are public like the rest of that page | Tests, simulation, live check |
| 24 to 26 Dec | AI answers fell back on the live site; a last review of code and documents; a README for judges | At most two AI stages, one retry after a 5xx, more tests, corrected documents, this README | The first fix, also retrying after a 429, was **replaced** the same day: a live burst showed that the limit lasts longer than the retry. The review asked to fix the API document's `timestamp`, which was already optional; it only got a test | Failing tests first, live questions before and after |

One mistake is visible in the history: Claude Code pushed `449a474` with a failing test and fixed the test in the next
commit.

## Known limitations

- AI answers took 2 to 9 seconds on 23 December and use Gemini's free tier, which has a limit per minute. After several quick questions, answers come from recorded data (`source: recorded_data`) until the minute has passed.
- With `ENABLE_BATCHING=true`, for the second of two batched orders the ETA leaves out the first stop, at most 1 km.
- The ETA uses straight lines at 20 km/h, not roads or traffic. It is labelled approximate.
- Item prices come from the request, because the brief defines no menu.
- Support answers are fixed English sentences chosen by the AI, so they are never wrong about the order but less conversational, and a question in Hindi is answered in English.
- A phone whose clock is over 60 seconds slow counts as offline, unless it sends no timestamp. The server cannot tell it from an old position.
- The live site on the free plan cannot handle the full load, see [Known performance limitations](#known-performance-limitations).
- There is no login; tokens come from the evaluation hook, the demo site or the token script.

## What comes next

1. Run the full load on a host with at least 0.5 CPU and record the result.
2. Work out the ETA from roads instead of straight lines.
3. Test a sustained load instead of a two-minute burst.
4. Real accounts with login, and push notifications to riders' phones.

## Project layout

```text
src/
  server.ts, worker.ts, all.ts   the API, the dispatch worker, and all processes together
  middleware/                    login, validation, rate limits, errors
  events/                        outbox and its publisher
  modules/                       orders, payments, riders, dispatch, tracking, support, ops, evaluation, demo
  docs/openapi.ts                the API document
scripts/                         simulator, seed, tokens, settings check
tests/                           integration and race tests
docs/results/                    raw output of the load runs
```

## Author

Yash, [@Yash-kitcoek](https://github.com/Yash-kitcoek). Built for India AI Open, Round 2, Backend.
