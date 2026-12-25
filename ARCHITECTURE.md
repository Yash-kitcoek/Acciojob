# Architecture

One codebase, three processes. Business rules are protected by MongoDB transactions and unique
indexes. The queue only decides when work runs, never whether it is correct.

```mermaid
flowchart LR
  C[Customer] & R[Restaurant] & D[Rider] -->|HTTPS| API
  P[Payment provider] -->|signed webhook| API
  API[API process] <-->|state, outbox| M[(MongoDB)]
  PUB[Outbox publisher] -->|reads outbox, expires offers| M
  PUB -->|dispatch jobs| Q[(Redis / BullMQ)]
  Q --> W[Dispatch worker]
  W -->|creates offers| M
  API & W -.->|order changed| Q
  Q -.->|pub/sub| API
  API ==>|SSE| C
  API -->|tools| AI[AI provider]
```

| Module | Responsibility |
|---|---|
| `orders` | Creation, idempotency, state machine |
| `payments` | Webhook signature, payment events |
| `dispatch` | Offers, accept, expiry, queue, worker |
| `riders` | Location, availability, nearest-rider search |
| `tracking` | SSE streams, snapshots, ETA |
| `support` | AI answers, tools, delay classification |
| `ops` | Totals and dispatch times |
| `evaluation`, `demo` | Test users; both are off by default |
| `events` | Outbox and its publisher |

On Render the three processes run in one service (`dist/all.js`) because the free plan offers only
one. If one dies, all stop and the platform restarts a complete system. Nothing is shared in memory,
so each can become its own service without code changes.

## Order lifecycle

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: verified payment
  ACCEPTED --> READY: restaurant
  READY --> PICKED_UP: assigned rider
  PICKED_UP --> DELIVERED: assigned rider
  PLACED --> CANCELLED: customer, restaurant
  ACCEPTED --> CANCELLED: customer, restaurant
  READY --> CANCELLED: restaurant
```

One table in `order.service.ts` holds every legal move and who may make it. An admin may make each
of them except `ACCEPTED`, which only a verified payment can set. Anything else returns 409, or 403
if that role can never do it. The brief does not define who may cancel when. This policy is a choice:
once food is cooked, the customer can no longer cancel.

Progress of the rider search is a separate field, `dispatch_status`: `NOT_QUEUED`, `QUEUED`,
`OFFER_PENDING`, `NO_RIDER_AVAILABLE`, `ASSIGNED`.

**Idempotent creation.** `Idempotency-Key` is required. The order and a record of (customer, key, hash of the body) are saved in one
transaction, with a unique index on customer and key. Of a hundred identical requests, one commits and
the others return its order. The same key with a different body returns 409. Keys last 24 hours.

## Payments

1. The raw bytes are kept, because the signature covers them exactly as sent. Compressed bodies are
   refused with 415, because unpacking would change the bytes.
2. HMAC-SHA256 is compared in constant time, then the timestamp must be within 5 minutes.
3. In one transaction, the event is stored under its unique id and the order moves from `PLACED` to
   `ACCEPTED`, if the amount matches.

A repeated event breaks the unique index, so nothing happens twice. A rejected event is not stored,
so a corrected delivery can still succeed.

## Dispatch

```mermaid
sequenceDiagram
  participant R as Restaurant
  participant A as API
  participant M as MongoDB
  participant P as Publisher
  participant W as Worker
  participant D as Rider
  R->>A: status READY
  A->>M: READY + outbox event (one transaction)
  A-->>R: 200
  P->>M: read outbox
  P->>W: job through Redis
  W->>M: find nearest eligible riders
  W->>M: reserve slot + create offer (one transaction)
  D->>A: accept
  A->>M: offer, order, assignment (one transaction)
  Note over P,M: after 30 s without accept
  P->>M: expire offer, free slot, new outbox event
```

**Who gets the offer.** The nearest rider to the restaurant who is online, was seen in the last 60
seconds, has a free slot and has not had this order before. One MongoDB `$geoNear` query over the `2dsphere` index
applies these conditions and sorts by distance, so a rider without a position is never found. The search starts at
3 km and doubles on each retry up to 10 km. A rider who already carries an order gets no preference.

The search only proposes a rider. The database decides: the reservation repeats the conditions and takes the slot in one
conditional update inside the transaction, because the rider may have changed since the search. If it fails, the next
nearest is tried.

**Two orders on one route (disabled in the submitted configuration).** Batching was evaluated because one trip for two
orders saves riders. It is disabled (`ENABLE_BATCHING=false` in `render.yaml` and by default) because it may ask a
farther rider first, while the brief requires the nearest available one. The setting is compared with the word
`true`, so the text `false` can never switch it on, and any other word stops the app at startup.

The code is kept. With `ENABLE_BATCHING=true`, before asking the nearest rider, it would look for one who already collects an
order for the same trip (`batching.ts`). That rider is asked first when all of these hold:

- They have exactly one unfinished order, from the same restaurant, and have not picked it up yet.
- Delivering both, the nearer first, is at most 1 km longer than delivering the farther one alone.
- They are at most 500 m farther from the restaurant than the nearest free rider, so food does not wait for a batch.
- They meet every normal condition: online, seen within 60 seconds, a free slot, not asked before.

This only changes who is asked first. The offer, the reservation and the accept are the same code as for any
order, so batching cannot cause a double assignment or exceed capacity. If that rider is gone or lets the offer
expire, the order goes to the nearest one. The audit trail shows `SAME_ROUTE` for the rider asked and
`BATCH_PREFERRED` for nearer ones. The ETA does not add the other stop, which costs at most 1 km, about 3 minutes.

**No rider.** How an order without a rider is searched for depends on its age:

| Ready for | Searches |
|---|---|
| Up to 60 minutes | By itself, with a delay that grows to 30 seconds |
| Up to 24 hours | When a rider nearby becomes free, and every 10 minutes |
| Longer | When its restaurant or an admin calls `POST /api/orders/:id/dispatch` |

When a rider goes online, pings after a silence, or gets a slot back, the 20 oldest waiting orders within 10 km
search again at once (`wake.ts`). A delayed job is moved forward. An order whose search stopped has no job any
more, so it gets a new one, which searches the full 10 km. If a wake-up is lost, the delayed job or the
10-minute check in the publisher finds the order. An order has one job and one open offer at most, so waking it
many times does nothing extra. Ordinary pings do not wake orders.

The 24-hour limit is there because food that has waited a day should not go out without somebody deciding it.
The metrics show `orders_searching`, `orders_search_stopped` and `oldest_waiting_ms`, the longest wait among
those searching.

### Offers

`PENDING` becomes `ACCEPTED`, `EXPIRED` or `CANCELLED`. All changes are conditional updates of
the same document from `PENDING`, so exactly one wins, however close together they run.

- **No double assignment.** A partial unique index allows one `PENDING` offer per order. A unique
  index allows one assignment per order. The order must have no rider when an accept commits.
- **Capacity.** One order uses one slot. Creating an offer takes the slot with a conditional
  decrement that cannot go below zero. Accepting keeps it. Expiry, cancellation and delivery each
  give it back in the same transaction as their state change, so it happens once.
- **Late accept.** The accept route compares `expiresAt` with the server clock. It refuses a late
  rider with `OFFER_EXPIRED` even if the expiry check has not run yet.
- **Going offline** ends the rider's open offers in the same transaction and queues those orders for the
  next rider, so nobody waits for the 30 seconds. An accept at the same moment either wins completely
  or is refused with `OFFER_NOT_PENDING`.
- **A silent rider** is offline after 60 seconds, for open offers too. The accept checks this and the rider's
  own switch again, whatever happened before. It is refused with
  `RIDER_OFFLINE`, and the same transaction frees the slot and queues the order for the next rider. An
  earlier version let such a rider accept; the brief's rule has no such exception.
- **Order and assignment move together.** Pickup, delivery and cancellation each require the assignment of
  that rider in the state before. If it is missing or different, nothing changes and the route returns 500
  `ASSIGNMENT_INCONSISTENT`, because continuing would leak or double a slot.
- **Expiry survives restarts.** `expiresAt` is in the database and checked every second. There are no
  in-memory timers.

An offer never needs a `SUPERSEDED` state: an order has one offer at a time, and it must end before
the next one starts.

### Audit trail

Each search records the riders nearer than the chosen one and why they were passed over: `OFFLINE`,
`STALE_LOCATION`, `INSUFFICIENT_CAPACITY`, `ALREADY_OFFERED` or `RESERVATION_CONFLICT`. Offers that
expired, or ended because the rider went offline, are recorded too. `GET /api/orders/:id/dispatch` shows them, and AI support uses them as evidence.

Each record lists at most the 10 nearest riders passed over, so in a crowded area some are not listed.
It is written after the offer commits and its errors are only logged, so it can never undo or block
a dispatch. The price is that a crash at that moment loses one record. Records hold distances, not
positions, and are deleted after 7 days.

### Delivery guarantees

The queue delivers at least once, so every step can safely run again.

| Failure | What happens |
|---|---|
| Redis is down | Orders and payments keep working, offers still expire, `/health/ready` returns 503. Outbox events wait in MongoDB and are published when Redis returns |
| Redis drops while customers are watching | Announcements in between are lost, so every open stream gets a fresh snapshot when the connection returns. New streams still open with the current state |
| A worker freezes and its job stalls | The queue runs the job again; it is logged and counted |
| MongoDB has no transactions, or a unique index cannot be created | The process refuses to start |
| Redis loses its data | Orders waiting over a minute are queued again; a stable job id prevents duplicates |
| A job runs twice | The second run finds a live offer, or a rider, and stops |
| The worker dies after committing an offer | The offer is valid; the rider sees it, or it expires |
| The publisher dies | Offers cannot be accepted late; expiry and publishing resume on restart |
| Two publishers run | Expiry and publishing are both safe to repeat |

## Locations

A ping is one conditional update: overwrite the rider's position if the new timestamp is newer.
Out-of-order pings therefore lose. No history is kept, so data does not grow with pings.

Two times are kept. `recordedAt` is the phone's time and only puts pings in order. `lastPingAt` is the
earlier of the phone's and the server's time, and decides who is online. So being online needs both a
recent message and a recent position:

| Ping | Result |
|---|---|
| More than 30 seconds in the future | 400 |
| Up to 30 seconds in the future | Saved, but counts from its arrival, so a fast clock gains nothing |
| 40 seconds old | Saved; the rider stays online for 20 more seconds |
| 60 seconds old or more, or older than the stored one | `accepted: false`, nothing changes |
| Same time and same position as the stored one | `accepted: true`, nothing changes, so a repeat is safe |
| Same time, other position | `accepted: false`, because nothing shows which is right |
| No timestamp | The server's time is used |

A phone whose clock is more than 60 seconds slow therefore counts as offline until the clock is right. The
server cannot tell a slow clock from an old position, and sending a rider based on an old position is worse.
Such a phone can leave the timestamp out.

A new rider has no position at all. The search skips riders without one and a reservation needs a fresh
`lastPingAt`, so switching on without a ping brings no orders. No migration is needed.

| Riders | Writes per second at one ping every 5 seconds |
|---|---|
| 100 | 20 |
| 1,000 | 200 |
| 10,000 | 2,000 |

These are calculations, not measurements.

**Why MongoDB `2dsphere` and not Redis GEO.** Position, freshness and free slots live in one document,
so search and reservation use the same data and the same transaction. Redis GEO would take writes
faster, but could disagree with the database, and every candidate would still need checking there.
The next steps for a larger fleet would be batching writes, sharding riders by city, and then using
Redis GEO for the search only.

**Rider status.** `status` is `ONLINE` when the rider switched on and was heard from in the last 60
seconds, otherwise `OFFLINE`. It is worked out when read, so it cannot be out of date.

## Tracking

`GET /api/orders/:id/track` checks ownership, then sends the current state at once and again after
each change. Any process can announce "order changed" through Redis pub/sub. Each API process with a
listener reads the state once and sends it to all its listeners. A comment every 15 seconds keeps
proxies from closing the connection.

GPS noise is not sent: if the rider moved under 10 metres and nothing else changed, the update is
skipped, for at most 10 seconds.

Riders can hear about offers the same way, at `GET /api/riders/:id/offers/stream`. A notification
never assigns anything; only the accept route does.

A stream ends when its token expires. A client that reads too slowly is dropped once 64 KB wait for it, and
several changes in quick succession are sent as one snapshot, so memory stays bounded.

Every event is the complete state, so a client that reconnects or misses an event is never wrong.
The cost is one database read per change of a watched order. Coordinates are sent, but no addresses,
phone numbers or names.

**ETA** = straight-line distance / 20 km/h + 3 minutes, at least 5. Before pickup, the path goes
through the restaurant. If the rider was last seen over 60 seconds ago, there is no ETA.

## AI support

`POST /api/support/ask` checks access first. Another customer's order and an unknown one return the
same 404. The model then looks things up with four read-only tools:

| Tool | Returns |
|---|---|
| `get_order_details` | Status, payment, items, recorded times |
| `get_order_tracking` | Distance to the next stop, whether the position is stale, ETA |
| `get_dispatch_status` | Search progress, number of expired offers |
| `classify_delay_reason` | Reason code and evidence |

- The tools take no arguments and are fixed to the checked order, so no question can reach another.
- Customer ids, coordinates and tokens are never sent to the provider.
- The server decides which lookup a question needs. "Why is it late?" needs `classify_delay_reason`,
  "Where is my order?" needs `get_order_tracking`. A reply without it is dropped.
- **The model writes nothing the customer reads.** It ends by choosing from a fixed list: `STATUS`,
  `RIDER`, `ARRIVAL`, `DELAY`, `DISPATCH`, `PAYMENT`, `ITEMS`, `OUT_OF_SCOPE`. The server writes those
  sentences from the database (`facts.ts`). So the model can pick an unhelpful fact, but it cannot invent a
  status, place, time or cause.
- For the brief's two questions the server always includes the facts they need, whatever was chosen.
- The support workflow has two logical AI stages, the lookups and then the choice, because free plans allow few requests a
  minute. Each stage may retry once, a second later, after a retryable HTTP 5xx failure. HTTP 429 responses are not
  retried, because that limit lasts longer than a second, and neither is any other error. Consequently, the workflow
  makes two provider HTTP requests normally and up to four in the worst case, all within one time limit of 25 seconds.
- A failure, timeout, refusal or invalid choice makes the server choose the facts itself. The answer is
  then marked `recorded_data`.
- The response lists the facts, the tools used, the delay reason, its evidence and a confidence.

An earlier version let the model write and searched its text for false claims. Tests showed that sentences
such as "Your rider Ramesh is near MG Road" passed, because no list of forbidden wordings is complete.
The price of the change is less conversational answers, in English only.

**Delay reasons** are rules over recorded data: `AWAITING_PAYMENT`, `RESTAURANT_PREPARATION_DELAY`
(20 minutes after acceptance), `RIDER_SEARCH_DELAY`, `RIDER_OFFER_EXPIRED`, `WAITING_FOR_PICKUP`, `RIDER_EN_ROUTE`,
`LOCATION_STALE`, `NO_DELAY_OBSERVED`, `ORDER_CLOSED`, `UNKNOWN_OR_INSUFFICIENT_DATA`. Traffic is never named,
because there is no traffic data.

The provider is anything that speaks OpenAI's chat format, set by `SUPPORT_AI_BASE_URL` and
`SUPPORT_AI_MODEL`: Gemini by default, or Groq by changing settings only. At most
`SUPPORT_AI_DAILY_LIMIT` questions a day (200) go to the AI, because test tokens are public. The count is
in MongoDB, so a restart does not reset it and several API processes share it.

## Data model

| Collection | Key indexes | Why |
|---|---|---|
| `orders` | status + createdAt; rider + status | Recovery sweep; notifying a rider's orders |
| `riders` | `2dsphere` on location | Nearest-rider search |
| `restaurants` | | Pickup position |
| `offers` | **unique order while `PENDING`**; rider + status + expiry; status + expiry | One live offer; a rider's offers; expiry |
| `assignments` | **unique order** | One rider per order |
| `paymentevents` | **unique event id** | Replays |
| `idempotencyrecords` | **unique customer + key**; expires after 24 hours | Duplicate orders |
| `outboxevents` | status + createdAt | Publishing |
| `dispatchattempts` | order; expires after 7 days | Audit trail |
| `aiusages` | | AI questions per day |

Every process waits for its indexes before it starts working. Creating a missing one never changes data;
a unique index fails if existing records already break it. All three processes ask for the same indexes, which
MongoDB treats as nothing to do. A separate migration step would save that, but a forgotten step would then
mean running without the rule of one rider per order. Indexes are never dropped automatically.

## Operations

`GET /api/ops/metrics` separates counts from the last 24 hours, the state now, and safety checks over all
data. Percentiles are nearest-rank.

The strongest check is the slot ledger: for every rider, `total - free` slots must equal the slots held by
open offers and unfinished orders. It reads all three in one snapshot. A leaked slot shows up as a
mismatch even when every number still looks valid. Reservations of deleted riders are counted separately.

**Delay reasons.** `last_24_hours.delay_reasons` runs the classifier of the support answers over the unfinished orders
created in the last 24 hours, as they are now, and counts each order once. It is calculated when read, from three
queries, for the newest 2,000 orders at most, and shared for 5 seconds. Only reasons that hold an order up are listed;
orders on time or on their way are only part of `unfinished_orders`. An order whose rider or times are missing counts as
`UNKNOWN_OR_INSUFFICIENT_DATA`.

The admin route needs an admin token. The demo site shows the same totals without a login while `DEMO_MODE=true`; they
contain no ids, names or positions.

**Settings** are checked at startup, and an invalid one stops the process with its name, never its value. The API logs a
warning for a missing secret or a value that differs from the brief. `npm run check-config` prints the full list.

## Deployment and capacity

| Part | Where | Plan |
|---|---|---|
| API, worker, publisher | One Render web service in Singapore, started by `dist/all.js` | Free, 0.1 CPU, 512 MB, sleeps after 15 idle minutes |
| Queue | Render Key Value, `noeviction` | Free, loses its data on a restart; waiting orders are queued again from MongoDB |
| Database | MongoDB Atlas in Mumbai, replica set | Free M0 |

`/health/live` names the deployed commit. `/health/ready` checks MongoDB transactions and Redis.

A local run at 119 requests per second, measured on 24 December 2026 with a CPU profile and MongoDB's own profiler:

| Measured | Result |
|---|---|
| CPU of API, worker, publisher | 16%, 8% and 5% of one laptop core, including the profiler |
| Event loop delay, 99th percentile | 12 ms, so nothing blocks it |
| Dispatch and order queries | All use an index. Nearest-rider search: p50 2 ms, p95 5 ms |
| Location ping in MongoDB | p50 9 ms, p95 19 ms |
| Dispatch job | Waits p95 3 ms in the queue, runs p95 61 ms |

So neither the queue nor a query limits the live site. The work is spread over Express, Mongoose and the database
driver, and needs more than twice the CPU that the free plan has. Splitting the processes into three services would not
help on free plans, because Render offers no free background workers.

## Security

- Tokens carry the user and role, and are checked for signature, issuer, audience and expiry.
- Identity always comes from the token. A path naming another rider returns 403.
- Requests are validated by schema and unknown fields are dropped.
- Every response carries `X-Request-Id`, and so does each log line the request causes.
- Rate limits return 429 with `Retry-After`. All are settings:

| Limit | Default per minute | Counted per |
|---|---|---|
| All `/api` requests | 1200 | Token, so many riders can share one network |
| Location pings | 120 (12 are needed) | Rider |
| Support questions | 30 | User |
| Seeding test users | 60 | Address |
| Refused webhooks; valid payments are never counted | 300 | Address |
| Requests refused with 401 | 300 | Address |

- Unexpected errors return a generic message; details stay in the logs.
- The database accepts connections only from Render's address ranges.
- The evaluation hook and demo hand out tokens for test users to anyone. That is their purpose, so
  both are off unless switched on, and neither can create an admin.

## Trade-offs and scaling

| Choice | Gain | Cost |
|---|---|---|
| Modular monolith | One deployment, simple transactions | Modules scale together within a process |
| Transactions for offers | Clear guarantees | Retries when many orders want the same rider |
| Polling outbox every second | No lost events, simple | Up to a second of delay |
| Riders' offer lists share one read, at most 0.5 s old | 100 polling riders cost 2 reads a second, not 100 | An offer can show 0.5 s late; accepting always checks the database |
| Full state per tracking event | Reconnect is trivial | More bytes and one read per change |
| One offer at a time | Fair, no revoked offers | A silent rider costs 30 seconds |

50,000 orders a day averages 0.6 per second; meal peaks are several times that. The queue absorbs
bursts, and more workers or API processes can be added because all state is in MongoDB and Redis. The
first limits would be rider pings and tracking reads, not dispatch.
