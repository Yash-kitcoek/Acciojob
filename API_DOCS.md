# API

Send `Authorization: Bearer <token>` on every `/api` route except `POST /api/demo/session`.
Tokens are JWTs with `userId` and `role` (`customer`, `rider`, `restaurant` or `admin`), signed
with `JWT_SECRET` and carrying the configured issuer and audience. Locally, create some with
`npm run generate-tokens`.

Coordinates in GeoJSON are `[longitude, latitude]`.

## Orders

| Route | Role | Success |
|---|---|---|
| `POST /api/orders` | customer | 201 |
| `GET /api/orders/my-orders` | customer | 200 |
| `GET /api/orders/:orderId` | owning customer, assigned rider, restaurant | 200 |
| `POST /api/orders/:orderId/ready` | restaurant | 202, dispatch is queued |
| `POST /api/orders/:orderId/pickup` | assigned rider | 200 |
| `POST /api/orders/:orderId/deliver` | assigned rider | 200 |
| `POST /api/orders/:orderId/cancel` | owning customer, before pickup | 200 |

`admin` may call all of these except `my-orders`.

Create an order:

```json
{
  "restaurantLocation": { "type": "Point", "coordinates": [73.8567, 18.5204] },
  "deliveryLocation": { "type": "Point", "coordinates": [73.87, 18.53] },
  "capacityUnits": 2
}
```

`capacityUnits` is a whole number from 1 to 10. Response:

```json
{ "orderId": "...", "status": "CREATED", "createdAt": "..." }
```

Mark it ready. The response comes back before any rider is chosen:

```json
{ "orderId": "...", "status": "READY_FOR_DISPATCH", "dispatchStatus": "QUEUED", "message": "Order dispatch queued" }
```

Statuses: `CREATED`, `PREPARING`, `READY_FOR_DISPATCH`, `ASSIGNED`, `PICKED_UP`, `DELIVERED`,
`CANCELLED`. A transition that is not allowed returns 409.

## Riders

The rider is always taken from the token, never from the request.

| Route | Body |
|---|---|
| `GET /api/riders/me` | none |
| `PATCH /api/riders/me/availability` | `{ "isOnline": true }` |
| `POST /api/riders/me/location` | `{ "latitude": 18.52, "longitude": 73.85, "recordedAt": "2026-12-22T10:30:05.000Z" }` |

`recordedAt` is optional. A ping older than the stored one is accepted but ignored. A ping more
than 30 seconds in the future returns 400. Limit: 5 pings per rider every 10 seconds.

## Tracking

`GET /api/tracking/:orderId`, for the owning customer, assigned rider, restaurant or admin:

```json
{
  "orderId": "...",
  "status": "PICKED_UP",
  "rider": { "location": { "latitude": 18.52, "longitude": 73.85 }, "lastPingAt": "..." },
  "etaMinutes": 12
}
```

`rider` and `etaMinutes` are `null` until a rider is assigned.

### WebSocket (Socket.IO)

```js
const socket = io(baseUrl, { auth: { token } });
socket.on('connect', () => socket.emit('track-order', orderId));
```

| Event | Payload |
|---|---|
| `tracking-started` | `{ orderId }` |
| `order.status.updated` | `{ orderId, status }` |
| `rider.location.updated` | `{ orderId, location: { lat, lng }, recordedAt, orderStatus, etaMinutes }` |
| `error` | `{ message }` |

Events sent while a client is disconnected are not replayed. On `connect`, emit `track-order`
again and fetch the tracking snapshot.

## Demo

Only available when `DEMO_MODE=true`.

| Route | Purpose |
|---|---|
| `POST /api/demo/session` | Creates five riders in an unused city and returns tokens for them, a customer and a restaurant |
| `POST /api/demo/race` | Dispatches one order 100 times at once, then two orders for one rider's last space, and returns the saved result |

## Health

`GET /health/live` answers while the process runs. `GET /health/ready` checks MongoDB and Redis
and returns 503 if either is down.

## Errors

```json
{ "error": { "message": "Order not found", "code": "NOT_FOUND" } }
```

| Status | Code |
|---|---|
| 400 | `VALIDATION_ERROR` |
| 401 | `UNAUTHORIZED` |
| 403 | `FORBIDDEN` |
| 404 | `NOT_FOUND` |
| 409 | `CONFLICT` |
| 429 | none, plain text: too many requests |
| 500 | `INTERNAL_ERROR` |
| 503 | `DEMO_BUSY` |
