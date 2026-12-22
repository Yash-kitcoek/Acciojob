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

**Idempotent creation.** The order and a record of (customer, key, hash of the body) are saved in one
transaction, with a unique index on customer and key. Of twenty identical requests, one commits and
the others return its order. The same key with a different body returns 409. Keys last 24 hours.

## Payments

1. The raw bytes are kept, because the signature covers them exactly as sent.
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
seconds, has a free slot and has not had this order before. The search starts at 3 km and doubles on
each retry up to 10 km. The reservation repeats these conditions inside the transaction, because the
rider may have changed since the search.

**No rider.** The job is delayed with backoff of up to 30 seconds and tried again for 60 minutes.

### Offers

`PENDING` becomes `ACCEPTED`, `EXPIRED` or `CANCELLED`. All three changes are conditional updates of
the same document from `PENDING`, so exactly one wins, however close together they run.

- **No double assignment.** A partial unique index allows one `PENDING` offer per order. A unique
  index allows one assignment per order. The order must have no rider when an accept commits.
- **Capacity.** One order uses one slot. Creating an offer takes the slot with a conditional
  decrement that cannot go below zero. Accepting keeps it. Expiry, cancellation and delivery each
  give it back in the same transaction as their state change, so it happens once.
- **Late accept.** The accept route compares `expiresAt` with the server clock. It refuses a late
  rider with `OFFER_EXPIRED` even if the expiry check has not run yet.
- **Expiry survives restarts.** `expiresAt` is in the database and checked every second. There are no
  in-memory timers.

### Delivery guarantees

The queue delivers at least once, so every step can safely run again.

| Failure | What happens |
|---|---|
| Redis is down when an order becomes ready | The outbox event stays in MongoDB and is published later |
| Redis loses its data | Orders waiting over a minute are queued again; a stable job id prevents duplicates |
| A job runs twice | The second run finds a live offer, or a rider, and stops |
| The worker dies after committing an offer | The offer is valid; the rider sees it, or it expires |
| The publisher dies | Offers cannot be accepted late; expiry and publishing resume on restart |
| Two publishers run | Expiry and publishing are both safe to repeat |

## Locations

A ping is one conditional update: overwrite the rider's position if the new timestamp is not older.
Out-of-order pings therefore lose. No history is kept, so data does not grow with pings.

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

## Tracking

`GET /api/orders/:id/track` checks ownership, then sends the current state at once and again after
each change. Any process can announce "order changed" through Redis pub/sub. Each API process with a
listener reads the state once and sends it to all its listeners. A comment every 15 seconds keeps
proxies from closing the connection.

Every event is the complete state, so a client that reconnects or misses an event is never wrong.
The cost is one database read per change of a watched order. Coordinates are sent, but no addresses,
phone numbers or names.

**ETA** = straight-line distance / 20 km/h + 3 minutes, at least 5. Before pickup, the path goes
through the restaurant. If the rider was last seen over 60 seconds ago, there is no ETA.

## AI support

`POST /api/support/ask` checks access first. Another customer's order and an unknown one return the
same 404. The model then answers using four read-only tools:

| Tool | Returns |
|---|---|
| `get_order_details` | Status, payment, items, recorded times |
| `get_order_tracking` | Rider position, whether it is stale, ETA |
| `get_dispatch_status` | Search progress, number of expired offers |
| `classify_delay_reason` | Reason code and evidence |

- The tools take no arguments and are fixed to the checked order, so no question can reach another.
- Customer ids, addresses and tokens are never sent to the provider.
- A reply that used no tool, failed, timed out or was refused is dropped. The customer gets fixed
  sentences filled from the same tools, marked `recorded_data`.
- The response lists the tools used and the delay evidence.

The model can still word a fact badly. The structured `delay` field never comes from the model.

**Delay reasons** are rules over recorded data: `AWAITING_PAYMENT`, `RESTAURANT_PREPARATION_DELAY`
(20 minutes after acceptance), `RIDER_SEARCH_DELAY`, `WAITING_FOR_PICKUP`, `RIDER_EN_ROUTE`,
`LOCATION_STALE`, `NO_DELAY_OBSERVED`, `ORDER_CLOSED`, `INSUFFICIENT_DATA`. Traffic is never named,
because there is no traffic data.

The provider is anything that speaks OpenAI's chat format, set by `SUPPORT_AI_BASE_URL` and
`SUPPORT_AI_MODEL`: Gemini by default, or Groq by changing settings only. At most
`SUPPORT_AI_DAILY_LIMIT` questions a day (200) go to the AI, because test tokens are public.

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
| `dispatchattempts` | order + attempt | Why each search ended as it did |

## Security

- Tokens carry the user and role, and are checked for signature, issuer, audience and expiry.
- Identity always comes from the token. A path naming another rider returns 403.
- Requests are validated by schema and unknown fields are dropped.
- Rate limits are per token, so many riders can share one network.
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
