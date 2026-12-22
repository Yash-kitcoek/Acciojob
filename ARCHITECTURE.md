# Tomato Live - Architecture Documentation

## System Overview

Tomato Live is a backend system for food delivery order dispatch and real-time tracking. It handles 50,000 orders/day, assigns riders based on proximity and availability, enforces capacity constraints, and provides live location tracking.

## Core Requirements

1. **Nearest Eligible Rider**: Select rider based on distance, online status, fresh GPS ping, and available capacity
2. **No Duplicate Assignment**: Concurrent requests must not assign the same order twice
3. **Capacity Safety**: Multiple orders cannot exceed a rider's capacity
4. **Async Dispatch**: HTTP response returns immediately; worker handles assignment
5. **Reliable Events**: Order state and dispatch event must commit atomically
6. **Live Tracking**: Customers see real-time rider location and ETA

## Architecture Diagram

```
┌─────────────┐
│  Restaurant │──┐
└─────────────┘  │
                 │  POST /orders/:id/ready
                 ↓
         ┌───────────────┐
         │  Order API    │
         │  (Express)    │
         └───────────────┘
                 │
                 │ DB Transaction:
                 │ 1. Update order status
                 │ 2. Insert outbox event
                 ↓
         ┌───────────────┐
         │   MongoDB     │
         │ orders+outbox │
         └───────────────┘
                 │
                 │ Outbox publisher polls
                 ↓
         ┌───────────────┐
         │ Redis/BullMQ  │
         │ dispatch queue│
         └───────────────┘
                 │
                 │ Job dequeued
                 ↓
         ┌───────────────┐
         │ Dispatch      │
         │ Worker        │
         └───────────────┘
                 │
                 │ 1. Geo search
                 │ 2. Atomic reservation
                 ↓
         ┌───────────────┐
         │   MongoDB     │
         │ riders+assign │
         └───────────────┘
                 │
                 │ Assignment event
                 ↓
         ┌───────────────┐
┌────────│ Tracking      │
│        │ Gateway (WS)  │
│        └───────────────┘
│                │
│                │ rider.location.updated
│                ↓
│        ┌───────────────┐
│        │   Customer    │
│        └───────────────┘
│
│ POST /riders/me/location
│
│        ┌───────────────┐
└────────│  Rider App    │
         └───────────────┘
```

## Component Responsibilities

| Component | Responsibility | Why Separate |
|-----------|----------------|--------------|
| **Order API** | Validate and persist order state; create dispatch intent | HTTP stays fast and predictable |
| **Outbox Publisher** | Poll pending events and enqueue to Redis | Prevents lost events if Redis fails after DB commit |
| **BullMQ Worker** | Select rider, reserve capacity, commit assignment | Retryable, scalable independently |
| **Location API** | Authenticate rider, validate GPS, update location | Separates untrusted device input |
| **Tracking Gateway** | Authorize subscriptions, broadcast location updates | Keeps persistent connections separate from request/response |

## Data Model

### Collections

#### `orders`
```javascript
{
  _id: ObjectId,
  customerId: String,
  restaurantLocation: GeoJSON Point,
  deliveryLocation: GeoJSON Point,
  capacityUnits: Number,
  status: Enum,
  assignedRiderId: String,
  createdAt: Date,
  updatedAt: Date
}
```

Indexes:
- `{ status: 1, createdAt: 1 }` - Find ready orders
- `{ assignedRiderId: 1, status: 1 }` - Rider's active orders

#### `riders`
```javascript
{
  _id: ObjectId,
  name: String,
  phoneNumber: String,
  passwordHash: String,
  isOnline: Boolean,
  location: GeoJSON Point,
  lastPingAt: Date,
  totalCapacityUnits: Number,
  availableCapacityUnits: Number,
  createdAt: Date,
  updatedAt: Date
}
```

Indexes:
- `{ location: "2dsphere" }` - **Critical**: Geospatial nearest-neighbor search
- `{ isOnline: 1, lastPingAt: 1, availableCapacityUnits: 1 }` - Eligibility filter

#### `assignments`
```javascript
{
  _id: ObjectId,
  orderId: String,  // UNIQUE INDEX - duplicate prevention
  riderId: String,
  status: Enum,
  reservedUnits: Number,
  assignedAt: Date,
  completedAt: Date,
  createdAt: Date,
  updatedAt: Date
}
```

Indexes:
- `{ orderId: 1 }` **UNIQUE** - **Critical**: Database-level duplicate guard
- `{ riderId: 1, status: 1 }` - Rider assignment history

#### `outbox_events`
```javascript
{
  _id: ObjectId,
  aggregateId: String,
  eventType: Enum,
  payload: Object,
  status: Enum (PENDING | PUBLISHED | FAILED),
  attempts: Number,
  createdAt: Date,
  publishedAt: Date,
}
```

Indexes:
- `{ status: 1, createdAt: 1 }` - Publisher scans

## State Machines

### Order Status
```
CREATED → PREPARING → READY_FOR_DISPATCH → ASSIGNED → PICKED_UP → DELIVERED
                                      ↓
                                  CANCELLED
```

**Rules:**
- Only `PREPARING` or `CREATED` can transition to `READY_FOR_DISPATCH`
- Once `ASSIGNED`, cannot go back to `READY_FOR_DISPATCH`

### Assignment Status
```
ASSIGNED → PICKED_UP → COMPLETED
    ↓
CANCELLED / FAILED
```

**Rules:**
- Capacity is released exactly once when status becomes `COMPLETED`, `CANCELLED`, or `FAILED`

## Core Flow: Order Dispatch

### 1. Mark Order Ready

```typescript
// Transaction:
const session = await mongoose.startSession();
session.startTransaction();

order.status = READY_FOR_DISPATCH;
await order.save({ session });

await OutboxEvent.create([{
  aggregateId: orderId,
  eventType: 'ORDER_READY',
  payload: { orderId, ... }
}], { session });

await session.commitTransaction();
```

**Why Transaction?**
- If Redis enqueue fails after order update, event remains in outbox
- Publisher retries later
- Avoids dual-write problem

### 2. Outbox Publisher

```typescript
const pending = await OutboxEvent.find({ status: 'PENDING' });

for (const event of pending) {
  await dispatchQueue.add('dispatch-order', 
    { orderId, eventId },
    { jobId: `dispatch-${orderId}` } // Stable ID prevents duplicates
  );
  
  event.status = 'PUBLISHED';
  await event.save();
}
```

**Why Stable Job ID?**
- If publisher crashes after enqueue but before marking published, retry won't create duplicate job

### 3. Worker Dispatch

#### Step 1: Validate Order
```typescript
const order = await Order.findById(orderId);

if (order.status !== READY_FOR_DISPATCH || order.assignedRiderId) {
  return; // Already assigned - idempotent
}
```

#### Step 2: Find Candidates
```typescript
const freshnessCutoff = new Date(Date.now() - LOCATION_TTL_MS);

const candidates = await Rider.find({
  location: {
    $near: {
      $geometry: { type: 'Point', coordinates: [lng, lat] },
      $maxDistance: radiusMeters
    }
  },
  isOnline: true,
  lastPingAt: { $gte: freshnessCutoff },
  availableCapacityUnits: { $gte: order.capacityUnits }
}).limit(MAX_CANDIDATES);
```

**GeoJSON Coordinate Order:** `[longitude, latitude]` ⚠️

#### Step 3: Atomic Reservation

```typescript
session.startTransaction();

// CRITICAL: Conditional atomic decrement
const result = await Rider.updateOne(
  {
    _id: candidate._id,
    isOnline: true,
    lastPingAt: { $gte: freshnessCutoff },
    availableCapacityUnits: { $gte: order.capacityUnits }
  },
  { $inc: { availableCapacityUnits: -order.capacityUnits } },
  { session }
);

if (result.matchedCount === 0) {
  await session.abortTransaction();
  continue; // Try next candidate
}

await Assignment.create([{
  orderId: order._id,
  riderId: candidate._id,
  reservedUnits: order.capacityUnits
}], { session });

// Conditional too: the order may have been cancelled since it was loaded
const updated = await Order.updateOne(
  { _id: order._id, status: READY_FOR_DISPATCH },
  { status: ASSIGNED, assignedRiderId: candidate._id },
  { session }
);
if (updated.matchedCount === 0) {
  await session.abortTransaction();
  return; // No longer dispatchable
}

await session.commitTransaction();
```

**Why Conditional Update?**
- Two workers read same rider as available
- Both try to reserve capacity
- Only one `updateOne` matches the conditions
- Other worker's `matchedCount === 0`, tries next rider

### No Rider Available
The job is re-delayed with exponential backoff (capped at 30 seconds) until the order is assigned or cancelled. The search radius doubles on each attempt, from `DISPATCH_INITIAL_RADIUS_METERS` up to `DISPATCH_MAX_RADIUS_METERS`.

### Lost Queue Jobs
Redis can lose jobs after the outbox event was marked published. Once a minute the publisher queues every order that has waited longer than a minute again. The stable job id makes this a no-op when the job still exists.

### Capacity Release
Delivery and cancellation update the order, the assignment and the rider's capacity in one transaction. Only the first valid transition succeeds, so capacity is released exactly once.

## Concurrency Invariants

### Duplicate Assignment Prevention

**Layers:**
1. **Queue**: Stable jobId reduces duplicate enqueue
2. **Worker**: Check order state before assignment
3. **Database**: Unique index on `assignments.orderId` is final guard
4. **Transaction**: Assignment + order + rider commit together

**Scenario:**
- 100 concurrent workers process same order
- All pass state check
- All try to insert assignment
- Unique index allows only one insert
- 99 get duplicate key error
- Error handler re-reads assignment, returns success

### Capacity Safety

**Scenario:**
- Rider has 3 units available
- Order A needs 2 units
- Order B needs 2 units
- Both workers select this rider

**Without Conditional Update:**
```typescript
const rider = await Rider.findById(id);
if (rider.availableCapacityUnits >= 2) {
  rider.availableCapacityUnits -= 2;
  await rider.save();
}
```
❌ **Result**: Both workers read 3, both subtract 2, final value = 1 (should be -1 or one rejection)

**With Conditional Update:**
```typescript
const result = await Rider.updateOne(
  { _id: id, availableCapacityUnits: { $gte: 2 } },
  { $inc: { availableCapacityUnits: -2 } }
);
if (result.matchedCount === 0) { /* retry */ }
```
✅ **Result**: One worker succeeds (3→1), other matchedCount=0 (1 < 2)

## GPS Location Handling

### Freshness Policy
- Rider must ping within last 15 seconds to be eligible
- Clock skew tolerance: 30 seconds
- Future timestamps beyond tolerance rejected

### Out-of-Order Handling
```typescript
if (deviceTimestamp < rider.lastPingAt) {
  return; // Silent ignore, don't overwrite newer location
}

rider.location = newLocation;
rider.lastPingAt = deviceTimestamp;
await rider.save();
```

## Real-Time Tracking

### Authentication
```typescript
io.use(async (socket, next) => {
  const token = socket.handshake.auth.token;
  const decoded = jwt.verify(token, JWT_SECRET);
  socket.user = decoded;
  next();
});
```

### Authorization
```typescript
socket.on('track-order', async (orderId) => {
  const order = await Order.findById(orderId);
  if (order.customerId !== socket.user.userId) {
    socket.emit('error', { message: 'Forbidden' });
    return;
  }
  await socket.join(`order:${orderId}`);
});
```

### Broadcast
The worker runs in a different process from the sockets, so events are published to a Redis channel. Every API process subscribes and forwards them to its own clients.

```typescript
// After rider location update:
io.to(`order:${orderId}`).emit('rider.location.updated', {
  orderId,
  location: { lat, lng },
  etaMinutes
});
```

## ETA Calculation

```typescript
distanceKm = haversine(riderLat, riderLng, destLat, destLng);
etaMinutes = ceil((distanceKm / ASSUMED_SPEED_KMPH) * 60) + BUFFER_MINUTES;
etaMinutes = max(etaMinutes, MIN_ETA);
```

**Limitations:**
- Uses straight-line distance, not road routing
- Constant speed assumption
- No traffic consideration

**Improvements:**
- Integrate Google Maps Distance Matrix API
- Apply real-time traffic multipliers

## Security

### Authentication
- JWT with issuer/audience validation
- 24-hour expiry
- Tokens signed with 32+ char secret

### Authorization
- Role-based: customer/rider/restaurant/admin
- Object-level: customer can only see own orders
- WebSocket room authorization before join

### Rate Limiting
- Global: 100 req/min per IP
- Location ping: 5 per 10 seconds per rider

### Input Validation
- Zod schemas at API boundary
- Longitude: [-180, 180]
- Latitude: [-90, 90]
- Capacity: [1, 10]

## Failure Modes & Handling

| Failure | Impact | Mitigation |
|---------|--------|------------|
| Redis down after order commit | Dispatch event not queued | Outbox retries |
| Worker crashes mid-transaction | Partial writes | Transaction rollback |
| Worker crashes after commit | Notification lost | Idempotent retry, durable outbox |
| All riders offline | No assignment | Return "no riders", retry policy |
| Duplicate requests | Race condition | Unique index + idempotent checks |
| Stale GPS | Bad distance calc | Freshness check in eligibility |

## Scaling Considerations

### Horizontal Scaling
- API: Stateless, scale by adding instances
- Worker: BullMQ concurrency * instance count
- WebSocket: Need sticky sessions or Redis adapter

### Database
- Indexes cover all hot queries
- Transactions require replica set
- Read replicas for GET queries

### Queue
- Partition by order region if needed
- Monitor queue depth and lag

### Bottlenecks
- Geo query performance: index scan + distance sort
- Transaction overhead: keep transactions short
- Capacity reservation contention: bounded by rider count

## Monitoring & Observability

### Metrics (Recommended)
- `dispatch_queue_wait_ms`: Time from enqueue to worker start
- `dispatch_duration_ms`: Rider selection + reservation time
- `dispatch_no_rider_total`: Orders without eligible riders
- `assignment_conflict_total`: Duplicate key errors
- `rider_location_age_seconds`: GPS freshness

### Logs
- Structured JSON logs
- Correlation IDs: orderId, jobId, eventId
- No secrets in logs

### Health Checks
- `/health/live`: Process alive
- `/health/ready`: MongoDB + Redis connectivity

## Deployment

### Process Topology
1. **API + WebSocket**: Express + Socket.IO
2. **Worker**: BullMQ worker
3. **Publisher**: Outbox publisher

### Environment
- Managed MongoDB (Atlas) with replica set
- Managed Redis (Upstash/Redis Cloud)
- Always-on hosting (Render/Railway)

### Database Requirements
- MongoDB 6+ with replica set
- Transactions enabled
- Indexes created before launch

## Testing Strategy

### Unit Tests
- ETA calculation
- Haversine distance
- State transitions
- Validation schemas

### Integration Tests
- API routes with real DB
- Worker with test queue
- Outbox publisher

### Concurrency Tests
1. **Same order 100 times**: Expect exactly 1 assignment
2. **Two orders, one rider, final capacity**: Expect no overbooking

### Load Tests
- 50k orders/day ≈ 0.6 orders/second average, ~6 req/s peak
- Not yet tested at scale

## Trade-Offs

| Decision | Benefit | Cost |
|----------|---------|------|
| MongoDB transactions | Consistency guarantees | Requires replica set, some overhead |
| Outbox pattern | Reliable event publication | Extra collection, polling overhead |
| Straight-line ETA | Simple, no external dependency | Less accurate than road routing |
| Conditional update | Prevents overbooking | Contention on popular riders |
| Unique index | Database-level guarantee | Insert errors need handling |

## Future Improvements

1. **Route-based ETA**: Integrate real routing API
2. **Dispatch Timeout**: Escalate orders that wait too long for a rider
3. **Load Balancing**: Consider rider current load, not just capacity
4. **Metrics Dashboard**: Prometheus + Grafana
5. **Chaos Testing**: Simulate network partitions, process crashes
6. **Multi-Region**: Partition by geography
