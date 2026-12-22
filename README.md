# Tomato Live Backend

Backend order dispatch and live tracking system for food delivery platform.

## 🎯 Problem Statement

Tomato Live serves 50,000 orders per day. When an order is ready, the system must assign the nearest free rider within seconds. It must prevent duplicate assignment, enforce rider carrying capacity, ingest rider location pings every five seconds, and let customers see live rider movement with an ETA.

## ✅ Features Implemented

| Feature | Status | Tested |
|---------|--------|--------|
| Order APIs and lifecycle | ✅ Implemented | ✅ Yes |
| Async dispatch with queue | ✅ Implemented | ✅ Yes |
| Nearest eligible rider selection | ✅ Implemented | ✅ Yes |
| No duplicate assignment | ✅ Implemented | ✅ Yes |
| Atomic capacity reservation | ✅ Implemented | ✅ Yes |
| GPS location ingestion | ✅ Implemented | ✅ Yes |
| Stale location handling | ✅ Implemented | ✅ Yes |
| Real-time tracking (WebSocket) | ✅ Implemented | ✅ Yes |
| ETA calculation | ✅ Implemented | ✅ Yes |
| Outbox pattern | ✅ Implemented | ✅ Yes |
| Concurrency safety | ✅ Implemented | ✅ Yes |

## 🏗️ Architecture

See [ARCHITECTURE.md](./ARCHITECTURE.md) for detailed system design.

**Key Design Decisions:**

1. **Outbox Pattern**: Order state and dispatch event committed in one transaction to prevent lost events
2. **Atomic Capacity Reservation**: Conditional MongoDB update ensures rider capacity never negative
3. **Unique Assignment Index**: Database-level guarantee prevents duplicate assignments
4. **Geospatial Queries**: 2dsphere index for efficient nearest-rider search
5. **Idempotent Workers**: Safe retry of failed dispatch attempts

## 🛠️ Tech Stack

- **Runtime**: Node.js 20+ with TypeScript
- **Framework**: Express.js
- **Database**: MongoDB (requires replica set for transactions)
- **Queue**: BullMQ + Redis
- **Real-time**: Socket.IO
- **Validation**: Zod
- **Testing**: Vitest + Supertest

## 📦 Prerequisites

- Node.js 20+
- MongoDB 6+ (configured as replica set)
- Redis 7+

## 🚀 Local Setup

1. **Clone repository**
```bash
git clone <repository-url>
cd tomato-live-backend
```

2. **Install dependencies**
```bash
npm install
```

3. **Configure environment**
```bash
cp .env.example .env
```

Edit `.env` with your MongoDB and Redis URLs. **Important**: MongoDB must be running as a replica set for transactions to work.

4. **Set up local MongoDB replica set** (if needed)
```bash
# Start MongoDB with replica set
mongod --replSet rs0 --port 27017 --dbpath /data/db

# In mongo shell, initialize replica set
mongosh
rs.initiate()
```

5. **Create indexes**
```bash
npm run db:indexes
```

6. **Seed demo data**
```bash
npm run db:seed
```

7. **Run all processes**

Terminal 1 - API Server:
```bash
npm run dev:api
```

Terminal 2 - Worker:
```bash
npm run dev:worker
```

Terminal 3 - Outbox Publisher:
```bash
npm run dev:publisher
```

API available at: http://localhost:4000

## 🧪 Testing

```bash
# Run all tests
npm test

# Watch mode
npm run test:watch

# Concurrency tests only
npm run test:concurrency
```

## 📡 API Documentation

### Authentication

All API endpoints (except health) require a JWT token:

```
Authorization: Bearer <token>
```

Demo credentials:
- Phone: +919876543210
- Password: demo123
- Role: rider

### Endpoints

#### Health Check
```http
GET /health/ready
```

#### Create Order (Customer)
```http
POST /api/orders
Content-Type: application/json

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
```

#### Mark Order Ready (Restaurant)
```http
POST /api/orders/:orderId/ready
```

Response: `202 Accepted` - dispatch queued

#### Pick Up / Deliver (Assigned Rider)
```http
POST /api/orders/:orderId/pickup
POST /api/orders/:orderId/deliver
```

#### Cancel Before Pickup (Owning Customer)
```http
POST /api/orders/:orderId/cancel
```

Delivering or cancelling releases the rider's reserved capacity. An invalid transition returns `409 Conflict`.

#### Rider Location Ping
```http
POST /api/riders/me/location
Content-Type: application/json

{
  "latitude": 18.5204,
  "longitude": 73.8567,
  "recordedAt": "2024-12-21T10:30:05.000Z"
}
```

#### Get Tracking Snapshot
```http
GET /api/tracking/:orderId
```

### WebSocket Events

Connect to `ws://localhost:4000` with authentication:

```javascript
const socket = io('http://localhost:4000', {
  auth: { token: 'your-jwt-token' }
});

// Subscribe to order tracking
socket.emit('track-order', 'orderId');

// Listen for updates
socket.on('rider.location.updated', (data) => {
  console.log(data); // { orderId, location: { lat, lng }, recordedAt, orderStatus, etaMinutes }
});
socket.on('order.status.updated', (data) => {
  console.log(data); // { orderId, status }
});
```

## 🔒 Security

- JWT authentication with issuer/audience validation
- Role-based access control (customer/rider/restaurant/admin)
- Object-level authorization (customers can only see their own orders)
- Rate limiting (100 req/min globally, 5 pings/10sec per rider)
- CORS restricted to known origins
- Helmet security headers
- Input validation with Zod schemas

## 📊 Deployment

**Live URL**: [To be deployed]

**Requirements for Production**:
1. MongoDB Atlas cluster with replica set
2. Redis managed instance (Upstash/Redis Cloud)
3. Always-on hosting (Render/Railway/AWS)
4. Environment variables configured
5. All three processes running: API, worker, publisher

## 🧮 Concurrency Guarantees

**Duplicate Assignment Prevention**:
1. Worker checks order state before assignment
2. Unique index on `assignments.orderId`
3. Transaction ensures atomic commit
4. Duplicate key errors treated as idempotent success

**Capacity Safety**:
```javascript
// Conditional atomic decrement
await Rider.updateOne(
  {
    _id: riderId,
    isOnline: true,
    lastPingAt: { $gte: freshnessCutoff },
    availableCapacityUnits: { $gte: required }
  },
  { $inc: { availableCapacityUnits: -required } }
)
```

If `matchedCount === 0`, rider no longer eligible - try next candidate.

## 🤖 AI Usage Log

| Date | Tool | Task | Verification | Outcome |
|------|------|------|--------------|---------|
| 21-Dec-24 | Kiro AI | End-to-end implementation scaffold | Reviewed all code, checked MongoDB transactions, verified concurrency logic | Accepted with manual review |
| 21-Dec-24 | Kiro AI | Geospatial query implementation | Verified GeoJSON format, tested 2dsphere index | Accepted |
| 21-Dec-24 | Kiro AI | Atomic assignment transaction | Traced through conditional update logic, wrote concurrent test | Accepted after adding comments |
| 22-Dec-26 | Claude Code | Dispatch retry, order lifecycle, live tracking events, config fixes, tests | 16 automated tests against real MongoDB and Redis; smoke test of API, worker and publisher together | Pending author review |

## 📝 Known Limitations

1. **ETA**: Uses straight-line Haversine distance, not road routing
2. **Waiting orders**: An order with no rider nearby is retried at least every 30 seconds until assigned or cancelled; there is no timeout
3. **Metrics**: Basic logging only; production would need Prometheus/Grafana
4. **Load Testing**: Not yet tested at 50k orders/day scale

## 🎓 What I Learned

- MongoDB transactions require replica sets even in local development
- Conditional atomic updates are critical for preventing race conditions
- Outbox pattern solves dual-write problem elegantly
- WebSocket authentication needs special handling vs REST
- BullMQ provides at-least-once semantics, not exactly-once

## 📄 License

MIT

## 👤 Author

[Your Name]
- Email: [your.email@example.com]
- GitHub: [@yourusername]

## 🙏 Acknowledgments

Built for India AI Open - Round 2 Backend Challenge
