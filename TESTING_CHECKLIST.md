# Testing Checklist - Tomato Live Backend

## Pre-Testing Setup

### ✅ Environment Ready
- [ ] MongoDB replica set running (`rs.status()` shows PRIMARY)
- [ ] Redis server running (`redis-cli ping` returns PONG)
- [ ] `.env` file configured with correct values
- [ ] Dependencies installed (`npm install` completed)
- [ ] TypeScript compiled successfully (`npm run build`)
- [ ] Database indexes created (`npm run db:indexes`)
- [ ] Demo data seeded (`npm run db:seed`)

### ✅ All Services Running
- [ ] API Server: `npm run dev:api` (Terminal 1)
- [ ] Worker Process: `npm run dev:worker` (Terminal 2)
- [ ] Outbox Publisher: `npm run dev:publisher` (Terminal 3)

---

## 1. Health Checks

### Liveness Check
```bash
curl http://localhost:3000/health/live
```
**Expected**: `{ "status": "ok", "timestamp": "..." }`

### Readiness Check
```bash
curl http://localhost:3000/health/ready
```
**Expected**: `{ "status": "ready", "mongodb": "connected", "redis": "connected", "timestamp": "..." }`

**Result**: [ ] PASS / [ ] FAIL

---

## 2. Order Creation

### Create Order (Customer)
```bash
curl -X POST http://localhost:3000/api/orders \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <CUSTOMER_JWT>" \
  -d '{
    "pickupLocation": {
      "type": "Point",
      "coordinates": [77.5946, 12.9716]
    },
    "dropoffLocation": {
      "type": "Point",
      "coordinates": [77.6100, 12.9800]
    },
    "capacityUnits": 1
  }'
```

**Expected Response**:
```json
{
  "id": "...",
  "customerId": "...",
  "pickupLocation": { "type": "Point", "coordinates": [77.5946, 12.9716] },
  "dropoffLocation": { "type": "Point", "coordinates": [77.61, 12.98] },
  "capacityUnits": 1,
  "status": "PENDING",
  "createdAt": "...",
  "updatedAt": "..."
}
```

**Verification**:
- [ ] Order created with status PENDING
- [ ] Order ID returned
- [ ] `createdAt` timestamp present
- [ ] Check worker logs for dispatch job enqueued

**Result**: [ ] PASS / [ ] FAIL

---

## 3. Order Dispatch & Assignment

### Check Worker Logs
Watch Terminal 2 (worker) for:
```
[INFO] Processing dispatch job for order: <orderId>
[INFO] Searching for riders within 3000 meters...
[INFO] Found 2 eligible riders
[INFO] Assigned order <orderId> to rider <riderId>
```

### Verify Assignment in Database
```bash
mongosh
> use tomato-live
> db.assignments.findOne({ orderId: ObjectId("<orderId>") })
```

**Expected**:
```javascript
{
  _id: ObjectId("..."),
  orderId: ObjectId("..."),
  riderId: ObjectId("..."),
  status: 'ASSIGNED',
  assignedAt: ISODate("..."),
  createdAt: ISODate("..."),
  updatedAt: ISODate("...")
}
```

**Verification**:
- [ ] Assignment created with status ASSIGNED
- [ ] `riderId` populated
- [ ] `assignedAt` timestamp present
- [ ] Order status changed to ASSIGNED

### Check Order Status Updated
```bash
curl -X GET http://localhost:3000/api/orders/<orderId> \
  -H "Authorization: Bearer <CUSTOMER_JWT>"
```

**Expected**: `"status": "ASSIGNED"`

**Result**: [ ] PASS / [ ] FAIL

---

## 4. Rider Location Updates

### Update Rider Location
```bash
curl -X POST http://localhost:3000/api/riders/location \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <RIDER_JWT>" \
  -d '{
    "latitude": 12.9800,
    "longitude": 77.6100,
    "timestamp": "2026-12-21T10:30:00.000Z"
  }'
```

**Expected Response**:
```json
{
  "success": true,
  "location": {
    "type": "Point",
    "coordinates": [77.61, 12.98]
  },
  "lastPingAt": "2026-12-21T10:30:00.000Z"
}
```

**Verification**:
- [ ] Location updated successfully
- [ ] `lastPingAt` updated
- [ ] WebSocket event emitted (check Terminal 1 logs)

### Test Out-of-Order Location Rejection
```bash
# Send older timestamp (should be rejected)
curl -X POST http://localhost:3000/api/riders/location \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <RIDER_JWT>" \
  -d '{
    "latitude": 12.9700,
    "longitude": 77.6000,
    "timestamp": "2026-12-21T10:29:00.000Z"
  }'
```

**Expected**: `400 Bad Request` with error about stale location

**Result**: [ ] PASS / [ ] FAIL

---

## 5. Real-Time Tracking (WebSocket)

### Connect to WebSocket (Customer)
Use Socket.IO client or browser console:

```javascript
const socket = io('http://localhost:3000', {
  auth: { token: '<CUSTOMER_JWT>' }
});

socket.on('connect', () => {
  console.log('Connected!');
  socket.emit('subscribe-order', { orderId: '<orderId>' });
});

socket.on('location-update', (data) => {
  console.log('Rider location:', data);
});

socket.on('eta-update', (data) => {
  console.log('ETA:', data);
});

socket.on('status-change', (data) => {
  console.log('Order status:', data);
});
```

**Expected Events**:
- `connect` event fires
- `location-update` received when rider moves
- `eta-update` received with estimated minutes
- `status-change` received when order progresses

**Verification**:
- [ ] WebSocket connection established
- [ ] Authentication successful
- [ ] Subscribed to order room
- [ ] Location updates received in real-time
- [ ] ETA calculated correctly (Haversine distance / speed)

**Result**: [ ] PASS / [ ] FAIL

---

## 6. Concurrency & Race Conditions

### Run Automated Concurrency Tests
```bash
npm run test:concurrency
```

**Expected Output**:
```
✓ should not create duplicate assignments (100 concurrent requests)
✓ should not overbook rider capacity (atomic reservation)
✓ should handle concurrent location updates correctly
```

**Verification**:
- [ ] All tests pass
- [ ] No duplicate assignments created
- [ ] Rider capacity never goes negative
- [ ] No transaction conflicts

### Manual Concurrency Test (100 Concurrent Orders)

Create test script `test-concurrency.js`:
```javascript
const axios = require('axios');

async function createOrder(token) {
  return axios.post('http://localhost:3000/api/orders', {
    pickupLocation: {
      type: "Point",
      coordinates: [77.5946 + Math.random() * 0.1, 12.9716 + Math.random() * 0.1]
    },
    dropoffLocation: {
      type: "Point",
      coordinates: [77.61, 12.98]
    },
    capacityUnits: 1
  }, {
    headers: { Authorization: `Bearer ${token}` }
  });
}

async function test() {
  const token = '<CUSTOMER_JWT>';
  const promises = [];
  
  for (let i = 0; i < 100; i++) {
    promises.push(createOrder(token));
  }
  
  const results = await Promise.allSettled(promises);
  const succeeded = results.filter(r => r.status === 'fulfilled').length;
  
  console.log(`Created ${succeeded} orders concurrently`);
  
  // Check for duplicate assignments
  const orderIds = results
    .filter(r => r.status === 'fulfilled')
    .map(r => r.value.data.id);
  
  // Query database
  const { MongoClient } = require('mongodb');
  const client = await MongoClient.connect('mongodb://localhost:27017/tomato-live?replicaSet=rs0');
  const db = client.db('tomato-live');
  
  const assignments = await db.collection('assignments').find({
    orderId: { $in: orderIds.map(id => require('mongodb').ObjectId(id)) }
  }).toArray();
  
  console.log(`Total assignments: ${assignments.length}`);
  console.log(`Unique orderIds: ${new Set(assignments.map(a => a.orderId.toString())).size}`);
  
  if (assignments.length === new Set(assignments.map(a => a.orderId.toString())).size) {
    console.log('✅ No duplicate assignments!');
  } else {
    console.log('❌ Duplicate assignments found!');
  }
  
  await client.close();
}

test().catch(console.error);
```

Run:
```bash
node test-concurrency.js
```

**Result**: [ ] PASS / [ ] FAIL

---

## 7. Edge Cases & Error Handling

### No Available Riders
```bash
# Mark all riders offline
mongosh
> use tomato-live
> db.riders.updateMany({}, { $set: { isOnline: false } })

# Create new order
curl -X POST http://localhost:3000/api/orders ...
```

**Expected**: Order remains PENDING, worker retries expanding search radius

**Verification**:
- [ ] Order created successfully
- [ ] Worker logs show "No riders found" after max radius
- [ ] Order status remains PENDING
- [ ] Job retries with backoff

### Invalid JWT Token
```bash
curl -X GET http://localhost:3000/api/orders \
  -H "Authorization: Bearer invalid-token"
```

**Expected**: `401 Unauthorized`

**Result**: [ ] PASS / [ ] FAIL

### Missing Required Fields
```bash
curl -X POST http://localhost:3000/api/orders \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <CUSTOMER_JWT>" \
  -d '{
    "pickupLocation": {
      "type": "Point",
      "coordinates": [77.5946, 12.9716]
    }
  }'
```

**Expected**: `400 Bad Request` with validation error

**Result**: [ ] PASS / [ ] FAIL

### Invalid GeoJSON (Latitude/Longitude Reversed)
```bash
curl -X POST http://localhost:3000/api/orders \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <CUSTOMER_JWT>" \
  -d '{
    "pickupLocation": {
      "type": "Point",
      "coordinates": [12.9716, 77.5946]
    },
    "dropoffLocation": {
      "type": "Point",
      "coordinates": [12.98, 77.61]
    },
    "capacityUnits": 1
  }'
```

**Expected**: Order created, but dispatch may fail if no riders found (coordinates outside search area)

**Result**: [ ] PASS / [ ] FAIL

### Rate Limiting
```bash
# Send 150 requests in 1 second (limit: 100/15min)
for i in {1..150}; do
  curl -X GET http://localhost:3000/health/live &
done
wait
```

**Expected**: First 100 succeed, rest return `429 Too Many Requests`

**Result**: [ ] PASS / [ ] FAIL

---

## 8. Outbox Pattern Verification

### Check Outbox Events Created
```bash
mongosh
> use tomato-live
> db.outbox_events.find().sort({ createdAt: -1 }).limit(5).pretty()
```

**Expected**:
```javascript
{
  _id: ObjectId("..."),
  eventType: 'ORDER_ASSIGNED',
  aggregateId: ObjectId("..."), // orderId
  payload: { orderId: "...", riderId: "...", assignedAt: "..." },
  status: 'COMPLETED',
  createdAt: ISODate("..."),
  processedAt: ISODate("...")
}
```

**Verification**:
- [ ] Events created for ORDER_CREATED, ORDER_ASSIGNED
- [ ] Status transitions: PENDING → COMPLETED
- [ ] `processedAt` timestamp present after publisher runs
- [ ] No FAILED events (or retries succeeded)

**Result**: [ ] PASS / [ ] FAIL

---

## 9. Performance Benchmarks

### Single Order Creation Latency
```bash
time curl -X POST http://localhost:3000/api/orders \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <CUSTOMER_JWT>" \
  -d '{
    "pickupLocation": { "type": "Point", "coordinates": [77.5946, 12.9716] },
    "dropoffLocation": { "type": "Point", "coordinates": [77.61, 12.98] },
    "capacityUnits": 1
  }'
```

**Target**: < 200ms (p95)

**Actual**: _______ms

### Dispatch Latency (Order Created → Rider Assigned)
Check timestamps:
```bash
mongosh
> use tomato-live
> const order = db.orders.findOne({ _id: ObjectId("<orderId>") })
> const assignment = db.assignments.findOne({ orderId: order._id })
> (assignment.assignedAt - order.createdAt) / 1000
```

**Target**: < 2 seconds (includes outbox → queue → worker)

**Actual**: _______s

### Location Update Latency
```bash
time curl -X POST http://localhost:3000/api/riders/location \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <RIDER_JWT>" \
  -d '{
    "latitude": 12.9800,
    "longitude": 77.6100,
    "timestamp": "2026-12-21T10:30:00.000Z"
  }'
```

**Target**: < 100ms

**Actual**: _______ms

**Result**: [ ] PASS / [ ] FAIL

---

## 10. Database Integrity

### Check Unique Constraint on assignments.orderId
```bash
mongosh
> use tomato-live
> db.assignments.getIndexes()
```

**Expected**: `{ orderId: 1 }` with `unique: true`

### Attempt to Create Duplicate Assignment (Should Fail)
```bash
mongosh
> use tomato-live
> const orderId = db.orders.findOne()._id
> db.assignments.insertOne({ orderId: orderId, riderId: ObjectId(), status: 'ASSIGNED' })
```

**Expected**: `E11000 duplicate key error`

**Result**: [ ] PASS / [ ] FAIL

### Check Geospatial Index
```bash
mongosh
> use tomato-live
> db.riders.getIndexes()
```

**Expected**: `{ location: "2dsphere" }`

**Result**: [ ] PASS / [ ] FAIL

---

## Final Checklist

### Core Functionality
- [ ] Orders can be created
- [ ] Riders are assigned automatically
- [ ] Location updates work
- [ ] Real-time tracking via WebSocket works
- [ ] ETA calculation accurate

### Concurrency Safety
- [ ] No duplicate assignments (100 concurrent tests pass)
- [ ] Atomic capacity reservation works
- [ ] No race conditions in location updates

### Error Handling
- [ ] Invalid tokens rejected (401)
- [ ] Missing fields rejected (400)
- [ ] Rate limiting enforced (429)
- [ ] No riders scenario handled gracefully

### Performance
- [ ] API latency < 200ms (p95)
- [ ] Dispatch latency < 2s
- [ ] Location update < 100ms

### Database Integrity
- [ ] Unique indexes enforced
- [ ] Geospatial queries working
- [ ] Transactions prevent partial updates

### Production Readiness
- [ ] TypeScript compiles with no errors
- [ ] All tests pass
- [ ] Documentation complete
- [ ] Environment variables documented
- [ ] Deployment guide ready

---

## Test Results Summary

**Date**: _______________________  
**Tester**: _____________________  
**Environment**: [ ] Local / [ ] Staging / [ ] Production

**Overall Status**: [ ] ✅ ALL PASS / [ ] ⚠️ PARTIAL / [ ] ❌ FAILED

**Notes**:
_____________________________________________
_____________________________________________
_____________________________________________

**Issues Found**:
_____________________________________________
_____________________________________________
_____________________________________________

**Next Steps**:
_____________________________________________
_____________________________________________
_____________________________________________
