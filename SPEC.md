# Tomato Live - Problem Specification

## Competition Context

**India AI Open - Round 2: Backend Build**
- **Track**: Software Engineer (Backend)
- **Submission Window**: 21-27 December 2026
- **Safe Internal Deadline**: 26 December 2026, 11:59 PM IST
- **Scoring**: 50% Project + 50% Walkthrough

## Problem Statement

Tomato Live is a food delivery platform serving **50,000 orders per day** in one city.

When an order is marked ready by the restaurant, the system must:

1. **Assign the nearest free rider** within seconds
2. **Prevent duplicate assignment** (concurrent requests cannot assign the same order twice)
3. **Enforce rider carrying capacity** (riders have limited capacity units)
4. **Ingest rider location pings** every 5 seconds with validation
5. **Provide live tracking** to customers with real-time rider location and ETA

## Functional Requirements

### R1: Order Lifecycle
- Create order with pickup and delivery locations
- Track order status through valid state transitions
- Mark order ready for dispatch (restaurant action)

### R2: Asynchronous Dispatch
- HTTP request returns accepted response immediately
- Separate worker performs rider selection and assignment
- No synchronous blocking on rider search

### R3: Nearest Eligible Rider Selection
- Find riders within configured radius of pickup location
- Filter by:
  - Online status = true
  - Location ping age < configured freshness threshold
  - Available capacity >= order capacity units
- Select nearest rider among eligible candidates

### R4: No Duplicate Assignment
- One order can have at most one active assignment
- Concurrent dispatch requests must not create duplicates
- Idempotent retry behavior

### R5: Capacity Safety
- Rider capacity never negative
- Multiple concurrent orders cannot exceed rider capacity
- Atomic reservation prevents overbooking

### R6: GPS Location Ingestion
- Riders send location pings every ~5 seconds
- Validate coordinates (longitude: -180 to 180, latitude: -90 to 90)
- Reject future timestamps beyond clock skew tolerance
- Prevent out-of-order pings from overwriting newer locations

### R7: Real-Time Customer Tracking
- Authenticated WebSocket/SSE connection
- Customer subscribes to specific order tracking
- Receive rider location updates and ETA
- Reconnect recovery with snapshot endpoint

### R8: ETA Calculation
- Calculate estimated time of arrival
- Document calculation method and limitations
- Update when rider location changes significantly

### R9: Failure and Retry Handling
- Worker retries on transient failures
- Bounded retry attempts with exponential backoff
- Terminal states for permanent failures
- No lost dispatch events

### R10: Live Deployment
- API server publicly accessible
- Worker process running
- Database and Redis operational
- System available until 31 January 2027

## Technical Requirements

### Architecture
- **API Layer**: HTTP REST endpoints for order/rider/tracking
- **Queue & Worker**: Async dispatch with BullMQ or equivalent
- **Outbox Pattern**: Reliable event publication
- **Real-Time Gateway**: WebSocket or SSE for live tracking
- **Database**: MongoDB with replica set (transactions required)
- **Cache/Queue**: Redis

### Concurrency Safety
- Database transactions where needed
- Conditional atomic updates for capacity
- Unique constraints for critical invariants
- Idempotent worker design

### Security
- Authentication (JWT or session-based)
- Role-based access control (customer/rider/restaurant/admin)
- Object-level authorization (customer can only see own orders)
- Rate limiting on expensive endpoints
- Input validation

### Testing
- Unit tests for business logic
- Integration tests with real database
- Concurrency tests:
  - Same order dispatched 100 times → exactly 1 assignment
  - Two orders compete for final capacity → no overbooking
- API contract tests

### Documentation
- **README.md**: Setup, features, API docs, testing, deployment
- **ARCHITECTURE.md**: Design decisions, data model, sequence diagrams, concurrency invariants
- **SPEC.md**: This file - exact problem requirements
- **AI Usage Log**: Tools used, tasks, verification steps, outcomes

### Repository
- Public GitHub repository
- Created within competition window
- Meaningful commit history
- No secrets in code or history
- .gitignore properly configured

## Non-Functional Requirements

### Performance
- Ready endpoint returns within 500ms (queues work, doesn't wait)
- Worker processes dispatch within 2-5 seconds typically
- Geo query uses indexed 2dsphere search

### Reliability
- Order state and dispatch event committed atomically
- Worker failures don't lose events
- Graceful shutdown of all processes
- Health endpoints for liveness/readiness

### Observability
- Structured logging with correlation IDs
- Error messages don't leak internal details
- Health check endpoints
- Clear error codes and messages

## Acceptance Criteria Matrix

| ID | Requirement | Test | Demo |
|----|-------------|------|------|
| R1 | Order lifecycle | Integration test | Create order → mark ready |
| R2 | Async dispatch | HTTP returns before assignment | Log shows worker processes after response |
| R3 | Nearest eligible | Seed riders at known distances | Verify correct rider selected |
| R4 | No duplicates | 100 concurrent attempts → 1 assignment | Show assignment count = 1 |
| R5 | Capacity safety | 2 orders compete for final capacity | Show no negative capacity |
| R6 | GPS ingestion | Valid/stale/future/out-of-order tests | Show stale rejected, newer kept |
| R7 | Live tracking | WebSocket auth + subscribe + event | Customer receives location update |
| R8 | ETA visible | API returns etaMinutes | Document calculation method |
| R9 | Failure/retry | Simulate worker crash | Show retry succeeds |
| R10 | Live deployment | External smoke test | Public URL accessible |

## Example API Contract

**Note**: The locked problem statement may specify exact endpoint paths and field names. Use those exactly. The examples below are illustrative.

### Create Order
```http
POST /api/orders
Authorization: Bearer <customer-token>

{
  "restaurantLocation": {
    "type": "Point",
    "coordinates": [73.8567, 18.5204]
  },
  "deliveryLocation": {
    "type": "Point",
    "coordinates": [73.8700, 18.5300]
  },
  "capacityUnits": 2
}

Response: 201 Created
{
  "orderId": "...",
  "status": "CREATED"
}
```

### Mark Order Ready
```http
POST /api/orders/:orderId/ready
Authorization: Bearer <restaurant-token>

Response: 202 Accepted
{
  "orderId": "...",
  "status": "READY_FOR_DISPATCH",
  "dispatchStatus": "QUEUED"
}
```

### Rider Location Ping
```http
POST /api/riders/me/location
Authorization: Bearer <rider-token>

{
  "latitude": 18.5204,
  "longitude": 73.8567,
  "recordedAt": "2024-12-21T10:30:05.000Z"
}

Response: 200 OK
{
  "accepted": true,
  "receivedAt": "2024-12-21T10:30:05.120Z"
}
```

### Get Tracking Snapshot
```http
GET /api/tracking/:orderId
Authorization: Bearer <customer-token>

Response: 200 OK
{
  "orderId": "...",
  "status": "PICKED_UP",
  "rider": {
    "location": { "latitude": 18.5204, "longitude": 73.8567 },
    "lastPingAt": "2024-12-21T10:30:05.000Z"
  },
  "etaMinutes": 12
}
```

### WebSocket Events
```
Event: rider.location.updated
{
  "orderId": "...",
  "location": { "lat": 18.5204, "lng": 73.8567 },
  "recordedAt": "...",
  "orderStatus": "PICKED_UP",
  "etaMinutes": 12
}
```

## Data Model Requirements

### GeoJSON Format
```json
{
  "type": "Point",
  "coordinates": [longitude, latitude]
}
```
⚠️ **Order**: `[longitude, latitude]` NOT `[latitude, longitude]`

### Critical Indexes
- `riders.location`: 2dsphere index (geospatial queries)
- `assignments.orderId`: **UNIQUE** index (duplicate prevention)
- `riders.isOnline, lastPingAt, availableCapacityUnits`: compound (eligibility)
- `orders.status, createdAt`: query ready orders

### State Enums
```
OrderStatus: CREATED | PREPARING | READY_FOR_DISPATCH | ASSIGNED | PICKED_UP | DELIVERED | CANCELLED

AssignmentStatus: RESERVED | ASSIGNED | PICKED_UP | COMPLETED | CANCELLED | FAILED

OutboxEventStatus: PENDING | PUBLISHED | FAILED
```

## Deployment Requirements

- **Platform**: Free or paid hosting that supports always-on services
- **MongoDB**: Replica set required (transactions)
- **Redis**: Compatible with BullMQ
- **Processes**: API server + worker + outbox publisher all running
- **HTTPS/WSS**: Required for production
- **Availability**: Must remain up until 31 January 2027
- **Health Checks**: Both liveness and readiness endpoints

## Scoring Dimensions

### 1. Problem Understanding (25%)
- Did you model the real constraints?
- Are concurrency invariants enforced?
- Is capacity atomic and safe?

### 2. Build Quality (25%)
- Does the live deployment work?
- Do tests prove edge cases?
- Is code structured and maintainable?

### 3. AI Judgement (25%)
- What did AI assist with?
- What did you independently review?
- How did you test AI-generated code?
- Honest usage log

### 4. Explanation Ability (25%)
- Can you explain architecture decisions?
- Can you trace a dispatch flow?
- Can you explain concurrency safety?
- Can you discuss failure modes?

## Important Notes

1. **Exact Contract**: The dashboard's locked problem statement has exact endpoint names and fields. This SPEC.md is a reference - use the official brief exactly where it differs.

2. **MongoDB Transactions**: Local development needs `mongod --replSet rs0` and `rs.initiate()` in mongo shell.

3. **Deadline**: Dashboard shows 27 Dec, rules text says 26 Dec. Treat 26 December as safe deadline unless organizer confirms otherwise in writing.

4. **AI Usage**: Log what tools you used, for what tasks, and how you verified output. Never hide AI-generated code you didn't review.

5. **Demo Accounts**: Create safe demo accounts with documented credentials for testing.

6. **Secrets**: Never commit .env, tokens, or connection strings. Use .env.example with placeholders.

## Questions to Ask Organizer

1. Final deadline: 26 or 27 December?
2. Are exact API endpoint paths specified in locked brief?
3. Can we use managed services (Atlas, Upstash) or must everything be self-hosted?

## Success Checklist

- [ ] All 10 requirements implemented and tested
- [ ] Concurrency tests pass (duplicate prevention + capacity safety)
- [ ] Live deployment accessible from external network
- [ ] README, ARCHITECTURE, SPEC complete
- [ ] No secrets in repository
- [ ] AI usage log honest and complete
- [ ] Can explain every design decision
- [ ] Demo plan prepared (3-minute flow)
- [ ] Submitted before 26 Dec 11:59 PM IST
