# API Documentation - Tomato Live Backend

Base URL: `http://localhost:3000` (Development)  
Production: `https://api.tomato-live.com`

## Table of Contents
1. [Authentication](#authentication)
2. [Orders](#orders)
3. [Riders](#riders)
4. [Tracking](#tracking)
5. [Health](#health)
6. [WebSocket Events](#websocket-events)
7. [Error Codes](#error-codes)

---

## Authentication

All authenticated endpoints require a JWT token in the Authorization header:

```
Authorization: Bearer <jwt_token>
```

### JWT Payload Structure
```json
{
  "userId": "string (ObjectId)",
  "role": "CUSTOMER | RIDER | ADMIN"
}
```

**Note**: This demo assumes external authentication. JWT tokens must be issued by your auth service.

---

## Orders

### Create Order

**Endpoint**: `POST /api/orders`  
**Auth**: Required (CUSTOMER role)

Creates a new delivery order and triggers automatic rider assignment.

**Request Body**:
```json
{
  "pickupLocation": {
    "type": "Point",
    "coordinates": [77.5946, 12.9716]  // [longitude, latitude]
  },
  "dropoffLocation": {
    "type": "Point",
    "coordinates": [77.6100, 12.9800]  // [longitude, latitude]
  },
  "capacityUnits": 1  // 1-10, default: 1
}
```

**⚠️ GeoJSON Warning**: Coordinates are `[longitude, latitude]` - longitude comes FIRST!

**Response**: `201 Created`
```json
{
  "id": "676123abc456def789012345",
  "customerId": "676123abc456def789999999",
  "pickupLocation": {
    "type": "Point",
    "coordinates": [77.5946, 12.9716]
  },
  "dropoffLocation": {
    "type": "Point",
    "coordinates": [77.6100, 12.9800]
  },
  "capacityUnits": 1,
  "status": "PENDING",
  "createdAt": "2026-12-21T10:30:00.000Z",
  "updatedAt": "2026-12-21T10:30:00.000Z"
}
```

**Status Flow**:
1. `PENDING` - Order created, awaiting dispatch
2. `ASSIGNED` - Rider assigned (happens within 2 seconds typically)
3. `PICKED_UP` - Rider picked up the order
4. `DELIVERED` - Order delivered to customer
5. `CANCELLED` - Order cancelled

**Error Responses**:
- `400 Bad Request` - Invalid location format or capacity units
- `401 Unauthorized` - Missing or invalid JWT token
- `403 Forbidden` - User is not a customer
- `422 Unprocessable Entity` - Validation errors

---

### Get Order by ID

**Endpoint**: `GET /api/orders/:orderId`  
**Auth**: Required (CUSTOMER or RIDER or ADMIN)

Retrieves a specific order by ID.

**Path Parameters**:
- `orderId` (string, required) - Order ObjectId

**Response**: `200 OK`
```json
{
  "id": "676123abc456def789012345",
  "customerId": "676123abc456def789999999",
  "pickupLocation": {
    "type": "Point",
    "coordinates": [77.5946, 12.9716]
  },
  "dropoffLocation": {
    "type": "Point",
    "coordinates": [77.6100, 12.9800]
  },
  "capacityUnits": 1,
  "status": "ASSIGNED",
  "createdAt": "2026-12-21T10:30:00.000Z",
  "updatedAt": "2026-12-21T10:30:15.123Z"
}
```

**Authorization Rules**:
- Customers can only view their own orders
- Riders can view orders assigned to them
- Admins can view all orders

**Error Responses**:
- `404 Not Found` - Order does not exist
- `403 Forbidden` - User not authorized to view this order

---

### List Orders

**Endpoint**: `GET /api/orders`  
**Auth**: Required (CUSTOMER or ADMIN)

Lists orders for the authenticated user (or all orders for admins).

**Query Parameters**:
- `status` (string, optional) - Filter by status: `PENDING`, `ASSIGNED`, `PICKED_UP`, `DELIVERED`, `CANCELLED`
- `limit` (number, optional) - Results per page (default: 50, max: 100)
- `skip` (number, optional) - Skip N results (default: 0)

**Response**: `200 OK`
```json
{
  "orders": [
    {
      "id": "676123abc456def789012345",
      "customerId": "676123abc456def789999999",
      "pickupLocation": { "type": "Point", "coordinates": [77.5946, 12.9716] },
      "dropoffLocation": { "type": "Point", "coordinates": [77.61, 12.98] },
      "capacityUnits": 1,
      "status": "ASSIGNED",
      "createdAt": "2026-12-21T10:30:00.000Z",
      "updatedAt": "2026-12-21T10:30:15.123Z"
    }
  ],
  "total": 1,
  "limit": 50,
  "skip": 0
}
```

---

## Riders

### Update Rider Location

**Endpoint**: `POST /api/riders/location`  
**Auth**: Required (RIDER role)

Updates the rider's current GPS location. Must be called every 5 seconds while online.

**Request Body**:
```json
{
  "latitude": 12.9800,
  "longitude": 77.6100,
  "timestamp": "2026-12-21T10:30:00.000Z"  // ISO 8601 format
}
```

**Response**: `200 OK`
```json
{
  "success": true,
  "location": {
    "type": "Point",
    "coordinates": [77.6100, 12.9800]
  },
  "lastPingAt": "2026-12-21T10:30:00.000Z"
}
```

**Business Rules**:
- Out-of-order updates rejected (older timestamp than last update)
- Location updates trigger WebSocket events to subscribed customers
- Rider becomes eligible for dispatch only if `lastPingAt` is within last 15 seconds

**Error Responses**:
- `400 Bad Request` - Invalid coordinates or timestamp format
- `422 Unprocessable Entity` - Out-of-order location update (timestamp older than last update)

---

### Update Rider Status

**Endpoint**: `PATCH /api/riders/status`  
**Auth**: Required (RIDER role)

Updates rider's online/offline status and available capacity.

**Request Body**:
```json
{
  "isOnline": true,
  "availableCapacityUnits": 10  // Optional, default: 10
}
```

**Response**: `200 OK`
```json
{
  "success": true,
  "isOnline": true,
  "availableCapacityUnits": 10
}
```

**Business Rules**:
- Offline riders are not eligible for new assignments
- Capacity decreases atomically when order assigned
- Capacity must be >= 0 and <= 10

---

### Get Rider Profile

**Endpoint**: `GET /api/riders/me`  
**Auth**: Required (RIDER role)

Retrieves the authenticated rider's profile.

**Response**: `200 OK`
```json
{
  "id": "676123abc456def789888888",
  "name": "Raju Kumar",
  "email": "raju@example.com",
  "phone": "+919876543210",
  "vehicleType": "BIKE",
  "isOnline": true,
  "availableCapacityUnits": 8,
  "location": {
    "type": "Point",
    "coordinates": [77.6100, 12.9800]
  },
  "lastPingAt": "2026-12-21T10:30:00.000Z",
  "createdAt": "2026-12-01T00:00:00.000Z",
  "updatedAt": "2026-12-21T10:30:00.000Z"
}
```

---

### List Rider Assignments

**Endpoint**: `GET /api/riders/assignments`  
**Auth**: Required (RIDER role)

Lists all assignments for the authenticated rider.

**Query Parameters**:
- `status` (string, optional) - Filter by status: `ASSIGNED`, `PICKED_UP`, `DELIVERED`, `FAILED`
- `limit` (number, optional) - Default: 50

**Response**: `200 OK`
```json
{
  "assignments": [
    {
      "id": "676123abc456def789777777",
      "orderId": "676123abc456def789012345",
      "riderId": "676123abc456def789888888",
      "status": "ASSIGNED",
      "assignedAt": "2026-12-21T10:30:15.123Z",
      "order": {
        "pickupLocation": { "type": "Point", "coordinates": [77.5946, 12.9716] },
        "dropoffLocation": { "type": "Point", "coordinates": [77.61, 12.98] },
        "capacityUnits": 1
      }
    }
  ],
  "total": 1
}
```

---

## Tracking

### Get Order Tracking Info

**Endpoint**: `GET /api/tracking/:orderId`  
**Auth**: Required (CUSTOMER or RIDER)

Retrieves current tracking information for an order including rider location and ETA.

**Path Parameters**:
- `orderId` (string, required) - Order ObjectId

**Response**: `200 OK`
```json
{
  "orderId": "676123abc456def789012345",
  "status": "ASSIGNED",
  "assignment": {
    "riderId": "676123abc456def789888888",
    "assignedAt": "2026-12-21T10:30:15.123Z",
    "status": "ASSIGNED"
  },
  "riderLocation": {
    "type": "Point",
    "coordinates": [77.6100, 12.9800]
  },
  "eta": {
    "distanceMeters": 1234,
    "estimatedMinutes": 5
  },
  "updatedAt": "2026-12-21T10:35:00.000Z"
}
```

**ETA Calculation**:
- Distance: Haversine formula (straight-line distance)
- Speed: 20 km/h (configurable via `ETA_ASSUMED_SPEED_KMPH`)
- Formula: `minutes = (distanceMeters / 1000) / (speedKmph / 60)`

**Error Responses**:
- `404 Not Found` - Order not found or not yet assigned
- `403 Forbidden` - User not authorized to track this order

---

## Health

### Liveness Probe

**Endpoint**: `GET /health/live`  
**Auth**: Not required

Checks if the service is running.

**Response**: `200 OK`
```json
{
  "status": "ok",
  "timestamp": "2026-12-21T10:30:00.000Z"
}
```

---

### Readiness Probe

**Endpoint**: `GET /health/ready`  
**Auth**: Not required

Checks if the service is ready to handle requests (database and cache connected).

**Response**: `200 OK`
```json
{
  "status": "ready",
  "mongodb": "connected",
  "redis": "connected",
  "timestamp": "2026-12-21T10:30:00.000Z"
}
```

**Error Response**: `503 Service Unavailable`
```json
{
  "status": "not ready",
  "mongodb": "disconnected",
  "redis": "connected",
  "timestamp": "2026-12-21T10:30:00.000Z"
}
```

---

## WebSocket Events

Base URL: `ws://localhost:3000` (Development)

### Connection

```javascript
import { io } from 'socket.io-client';

const socket = io('http://localhost:3000', {
  auth: {
    token: '<jwt_token>'  // Required
  }
});
```

### Authentication

The JWT token is validated on connection. If invalid, the connection is refused.

**Error Event**:
```javascript
socket.on('connect_error', (error) => {
  console.error('Connection failed:', error.message);
  // "Authentication failed: Invalid token"
});
```

---

### Subscribe to Order Tracking

**Client Event**: `subscribe-order`

```javascript
socket.emit('subscribe-order', {
  orderId: '676123abc456def789012345'
});
```

**Success Response Event**: `subscribed`
```javascript
socket.on('subscribed', (data) => {
  console.log(data);
  // { orderId: '676123abc456def789012345', message: 'Subscribed to order tracking' }
});
```

**Error Response Event**: `error`
```javascript
socket.on('error', (error) => {
  console.error(error);
  // { message: 'Order not found or not authorized' }
});
```

**Authorization**:
- Customers can only subscribe to their own orders
- Riders can subscribe to orders assigned to them

---

### Location Update Event

**Server Event**: `location-update`

Emitted when the assigned rider's location changes.

```javascript
socket.on('location-update', (data) => {
  console.log(data);
});
```

**Payload**:
```json
{
  "orderId": "676123abc456def789012345",
  "location": {
    "type": "Point",
    "coordinates": [77.6100, 12.9800]
  },
  "timestamp": "2026-12-21T10:35:00.000Z"
}
```

**Frequency**: Every time rider sends location update (typically every 5 seconds)

---

### ETA Update Event

**Server Event**: `eta-update`

Emitted when ETA changes significantly (> 1 minute difference).

```javascript
socket.on('eta-update', (data) => {
  console.log(data);
});
```

**Payload**:
```json
{
  "orderId": "676123abc456def789012345",
  "eta": {
    "distanceMeters": 1234,
    "estimatedMinutes": 5
  },
  "timestamp": "2026-12-21T10:35:00.000Z"
}
```

---

### Status Change Event

**Server Event**: `status-change`

Emitted when order status changes (ASSIGNED → PICKED_UP → DELIVERED).

```javascript
socket.on('status-change', (data) => {
  console.log(data);
});
```

**Payload**:
```json
{
  "orderId": "676123abc456def789012345",
  "status": "PICKED_UP",
  "timestamp": "2026-12-21T10:40:00.000Z"
}
```

---

### Complete WebSocket Example

```javascript
import { io } from 'socket.io-client';

const socket = io('http://localhost:3000', {
  auth: { token: 'your-jwt-token' }
});

socket.on('connect', () => {
  console.log('Connected to WebSocket');
  
  // Subscribe to order tracking
  socket.emit('subscribe-order', {
    orderId: '676123abc456def789012345'
  });
});

socket.on('subscribed', (data) => {
  console.log('Subscribed:', data);
});

socket.on('location-update', (data) => {
  console.log('Rider location:', data.location.coordinates);
  // Update map marker
});

socket.on('eta-update', (data) => {
  console.log('ETA:', data.eta.estimatedMinutes, 'minutes');
  // Update UI
});

socket.on('status-change', (data) => {
  console.log('Order status:', data.status);
  // Update order status badge
});

socket.on('error', (error) => {
  console.error('Error:', error.message);
});

socket.on('disconnect', () => {
  console.log('Disconnected from WebSocket');
});
```

---

## Error Codes

### Standard HTTP Errors

| Code | Message | Description |
|------|---------|-------------|
| 400 | Bad Request | Invalid request format or parameters |
| 401 | Unauthorized | Missing or invalid JWT token |
| 403 | Forbidden | Authenticated but not authorized for this resource |
| 404 | Not Found | Resource does not exist |
| 422 | Unprocessable Entity | Validation failed |
| 429 | Too Many Requests | Rate limit exceeded |
| 500 | Internal Server Error | Unexpected server error |
| 503 | Service Unavailable | Service is temporarily unavailable |

### Error Response Format

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid pickup location coordinates",
    "details": {
      "field": "pickupLocation.coordinates",
      "value": [12.9716, 77.5946],
      "expected": "GeoJSON format with [longitude, latitude]"
    }
  }
}
```

### Custom Error Codes

| Code | HTTP Status | Description |
|------|-------------|-------------|
| `VALIDATION_ERROR` | 422 | Input validation failed |
| `AUTHENTICATION_FAILED` | 401 | Invalid or expired JWT token |
| `FORBIDDEN` | 403 | User lacks required permissions |
| `NOT_FOUND` | 404 | Resource not found |
| `CONFLICT` | 409 | Resource conflict (e.g., duplicate assignment) |
| `OUT_OF_ORDER_LOCATION` | 422 | Location timestamp older than last update |
| `NO_CAPACITY` | 422 | Rider has insufficient capacity |
| `RATE_LIMIT_EXCEEDED` | 429 | Too many requests |

---

## Rate Limits

### Global API Rate Limit
- **Limit**: 100 requests per 15 minutes per IP
- **Response**: `429 Too Many Requests`
- **Headers**:
  - `X-RateLimit-Limit: 100`
  - `X-RateLimit-Remaining: 95`
  - `X-RateLimit-Reset: 1703155800` (Unix timestamp)

### Location Update Rate Limit
- **Limit**: 20 requests per minute per rider
- **Recommended**: 1 request every 5 seconds (12 per minute)
- **Response**: `429 Too Many Requests`

---

## Best Practices

### For Frontend Developers

1. **GeoJSON Coordinates**: Always use `[longitude, latitude]` format - longitude first!
2. **WebSocket Reconnection**: Implement exponential backoff for reconnections
3. **Token Refresh**: Refresh JWT before expiration (check `exp` claim)
4. **Error Handling**: Always handle `401` and refresh token if needed
5. **ETA Display**: Round ETA to nearest minute for better UX
6. **Location Updates**: Send rider location every 5 seconds while active

### For Backend Integrations

1. **Idempotency**: Order creation is NOT idempotent - implement your own idempotency keys if needed
2. **Pagination**: Always use `limit` and `skip` for list endpoints
3. **Webhook Alternative**: Use WebSocket for real-time updates instead of polling
4. **Concurrency**: Our system handles race conditions - safe to call concurrently
5. **Timeouts**: Set timeout to 5 seconds for API calls, 30 seconds for WebSocket

---

## Testing

### Postman Collection

Import the following cURL commands into Postman:

```bash
# 1. Create Order
curl -X POST http://localhost:3000/api/orders \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <CUSTOMER_JWT>" \
  -d '{
    "pickupLocation": { "type": "Point", "coordinates": [77.5946, 12.9716] },
    "dropoffLocation": { "type": "Point", "coordinates": [77.61, 12.98] },
    "capacityUnits": 1
  }'

# 2. Update Rider Location
curl -X POST http://localhost:3000/api/riders/location \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <RIDER_JWT>" \
  -d '{
    "latitude": 12.9800,
    "longitude": 77.6100,
    "timestamp": "2026-12-21T10:30:00.000Z"
  }'

# 3. Get Tracking Info
curl -X GET http://localhost:3000/api/tracking/<orderId> \
  -H "Authorization: Bearer <CUSTOMER_JWT>"

# 4. Health Check
curl http://localhost:3000/health/ready
```

### Generate Test JWT Tokens

```javascript
// Use your auth service or create test tokens:
const jwt = require('jsonwebtoken');

const customerToken = jwt.sign(
  { userId: '<customerId>', role: 'CUSTOMER' },
  process.env.JWT_SECRET,
  { expiresIn: '7d' }
);

const riderToken = jwt.sign(
  { userId: '<riderId>', role: 'RIDER' },
  process.env.JWT_SECRET,
  { expiresIn: '7d' }
);

console.log('Customer:', customerToken);
console.log('Rider:', riderToken);
```

---

## Support

**Documentation Issues**: Open issue on GitHub  
**API Bugs**: Contact support@acciojob.com  
**Rate Limit Increase**: Contact admin

**Last Updated**: Dec 21, 2026  
**API Version**: 1.0.0
