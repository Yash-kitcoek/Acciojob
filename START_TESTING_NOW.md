# 🚀 START TESTING NOW - Quick Guide

**Time to Test**: ~30 minutes  
**Prerequisites**: MongoDB, Redis, Node.js installed

---

## Step 1: Setup MongoDB Replica Set (5 min)

### Windows PowerShell:
```powershell
# Terminal 1 - Start MongoDB with replica set
mongod --replSet rs0 --dbpath C:\data\db --port 27017
```

### New Terminal - Initialize Replica Set:
```powershell
mongosh
```

In MongoDB shell:
```javascript
rs.initiate()
rs.status()  // Wait until you see "stateStr": "PRIMARY"
exit
```

**✅ Checkpoint**: `rs.status()` shows one PRIMARY node

---

## Step 2: Start Redis (1 min)

### New Terminal (Terminal 2):
```powershell
# If Redis installed natively
redis-server

# OR Docker
docker run -d --name redis-tomato -p 6379:6379 redis:7-alpine
```

**✅ Checkpoint**: Terminal shows "Ready to accept connections"

---

## Step 3: Setup Project (5 min)

### In Project Directory (Terminal 3):
```powershell
cd d:\Hackthone\AccioJob

# Already done, verify
npm run build
```

**Expected**: TypeScript compiles with 0 errors

### Create Database Indexes:
```powershell
npm run db:indexes
```

**Expected Output**:
```
✓ Created 2dsphere index on riders.location
✓ Created unique index on assignments.orderId
✓ Created compound index on riders
✓ Created indexes on assignments
✓ Created indexes on outbox_events
✓ All indexes created successfully
```

### Seed Demo Data:
```powershell
npm run db:seed
```

**Expected Output**:
```
✓ Created 1 customer
✓ Created 5 riders
✓ Created 1 pending order
✓ Seed data created successfully
```

**✅ Checkpoint**: Database has demo data

---

## Step 4: Start All Services (2 min)

### Terminal 4 - API Server:
```powershell
npm run dev:api
```

**Expected**: 
```
[INFO] Server listening on port 3000
[INFO] MongoDB connected
[INFO] Redis connected
```

### Terminal 5 - Worker Process:
```powershell
npm run dev:worker
```

**Expected**:
```
[INFO] Worker started
[INFO] Connected to Redis
[INFO] Listening for dispatch jobs...
```

### Terminal 6 - Outbox Publisher:
```powershell
npm run dev:publisher
```

**Expected**:
```
[INFO] Outbox publisher started
[INFO] Polling interval: 1000ms
```

**✅ Checkpoint**: All 6 terminals running (MongoDB, Redis, API, Worker, Outbox, PowerShell)

---

## Step 5: Health Check (1 min)

### In Terminal 3 (or new terminal):
```powershell
# Liveness
curl http://localhost:3000/health/live

# Readiness
curl http://localhost:3000/health/ready
```

**Expected**: Both return `200 OK` with JSON

**✅ Checkpoint**: API is healthy and ready

---

## Step 6: Generate Test Tokens (2 min)

```powershell
npm run generate-tokens
```

**Expected**: Displays 3 JWT tokens (Customer, Rider, Admin)

**Copy the tokens** - you'll need them for testing!

**✅ Checkpoint**: test-tokens.json file created

---

## Step 7: Test Order Creation (5 min)

### Open test-tokens.json:
```powershell
Get-Content test-tokens.json
```

Copy the `customerToken` value.

### Create an order:
```powershell
# Replace <CUSTOMER_TOKEN> with actual token
curl -X POST http://localhost:3000/api/orders `
  -H "Content-Type: application/json" `
  -H "Authorization: Bearer <CUSTOMER_TOKEN>" `
  -d '{\"pickupLocation\":{\"type\":\"Point\",\"coordinates\":[77.5946,12.9716]},\"dropoffLocation\":{\"type\":\"Point\",\"coordinates\":[77.61,12.98]},\"capacityUnits\":1}'
```

**Expected Response**:
```json
{
  "id": "676xxx...",
  "customerId": "...",
  "pickupLocation": {...},
  "dropoffLocation": {...},
  "status": "PENDING",
  "createdAt": "..."
}
```

**✅ Checkpoint**: Order created with status PENDING

---

## Step 8: Verify Automatic Assignment (2 min)

### Watch Terminal 5 (Worker):
You should see logs like:
```
[INFO] Processing dispatch job for order: 676xxx...
[INFO] Searching for riders within 3000 meters...
[INFO] Found 2 eligible riders
[INFO] Assigned order to rider: 676yyy...
[INFO] Job completed successfully
```

### Check order status:
```powershell
# Replace <ORDER_ID> and <CUSTOMER_TOKEN>
curl -X GET http://localhost:3000/api/orders/<ORDER_ID> `
  -H "Authorization: Bearer <CUSTOMER_TOKEN>"
```

**Expected**: `"status": "ASSIGNED"`

**✅ Checkpoint**: Order automatically assigned to nearest rider

---

## Step 9: Test Location Update (3 min)

### Copy riderToken from test-tokens.json

### Update rider location:
```powershell
# Replace <RIDER_TOKEN> with actual token
curl -X POST http://localhost:3000/api/riders/location `
  -H "Content-Type: application/json" `
  -H "Authorization: Bearer <RIDER_TOKEN>" `
  -d '{\"latitude\":12.9800,\"longitude\":77.6100,\"timestamp\":\"2026-12-21T12:00:00.000Z\"}'
```

**Expected Response**:
```json
{
  "success": true,
  "location": {
    "type": "Point",
    "coordinates": [77.61, 12.98]
  },
  "lastPingAt": "2026-12-21T12:00:00.000Z"
}
```

**✅ Checkpoint**: Rider location updated

---

## Step 10: Test Tracking API (2 min)

### Get tracking info:
```powershell
# Replace <ORDER_ID> and <CUSTOMER_TOKEN>
curl -X GET http://localhost:3000/api/tracking/<ORDER_ID> `
  -H "Authorization: Bearer <CUSTOMER_TOKEN>"
```

**Expected Response**:
```json
{
  "orderId": "...",
  "status": "ASSIGNED",
  "assignment": {...},
  "riderLocation": {
    "type": "Point",
    "coordinates": [77.61, 12.98]
  },
  "eta": {
    "distanceMeters": 1234,
    "estimatedMinutes": 5
  }
}
```

**✅ Checkpoint**: Tracking API returns location and ETA

---

## Step 11: Run Concurrency Tests (5 min)

```powershell
npm run test:concurrency
```

**Expected Output**:
```
✓ should not create duplicate assignments (100 concurrent)
✓ should not overbook rider capacity

Test Files  1 passed (1)
     Tests  2 passed (2)
```

**✅ Checkpoint**: All concurrency tests pass

---

## 🎉 SUCCESS! What You Verified:

✅ **Core Features**:
- [x] Order creation works
- [x] Automatic rider assignment works
- [x] Location updates work
- [x] Tracking API works
- [x] ETA calculation works

✅ **Concurrency Safety**:
- [x] No duplicate assignments (tested with 100 concurrent)
- [x] No capacity overbooking (atomic reservation)

✅ **System Health**:
- [x] All services running
- [x] Database connected
- [x] Redis connected
- [x] Worker processing jobs
- [x] Outbox publishing events

---

## 🔍 Troubleshooting

### "MongoServerError: Transaction numbers only allowed on replica set"
**Solution**: Make sure MongoDB started with `--replSet rs0` and you ran `rs.initiate()`

### "No riders found within search radius"
**Solution**: Run `npm run db:seed` to create demo riders

### Worker not processing jobs
**Solution**: 
1. Check Redis is running: `redis-cli ping`
2. Check worker terminal for errors
3. Restart worker: Ctrl+C then `npm run dev:worker`

### "Authentication failed"
**Solution**: Regenerate tokens: `npm run generate-tokens`

---

## 📋 Next Steps

### Option A: Full Manual Testing
Follow the comprehensive checklist:
```powershell
Get-Content TESTING_CHECKLIST.md
```

### Option B: Deploy to Production
Follow the deployment guide:
```powershell
Get-Content DEPLOYMENT.md
```

### Option C: Build Demo Frontend
Create a simple UI to showcase the system visually.

---

## 📞 Quick Reference

### All Services Running?
```powershell
# Check processes
Get-Process mongod
Get-Process redis-server
# Check ports
netstat -ano | findstr ":3000"  # API
netstat -ano | findstr ":27017" # MongoDB
netstat -ano | findstr ":6379"  # Redis
```

### View Logs
```powershell
# API Server: Terminal 4
# Worker: Terminal 5
# Outbox: Terminal 6
# MongoDB: Terminal 1
# Redis: Terminal 2
```

### Stop All Services
```powershell
# Ctrl+C in each terminal
# Or kill all Node processes:
Stop-Process -Name node -Force
```

### Database Inspection
```powershell
mongosh
> use tomato-live
> db.orders.find().pretty()
> db.riders.find().pretty()
> db.assignments.find().pretty()
> db.outbox_events.find().sort({createdAt:-1}).limit(5).pretty()
```

---

## ✅ Testing Complete Checklist

- [ ] MongoDB replica set running
- [ ] Redis running
- [ ] TypeScript compiled (0 errors)
- [ ] Database indexes created
- [ ] Demo data seeded
- [ ] API server started (port 3000)
- [ ] Worker process started
- [ ] Outbox publisher started
- [ ] Health checks pass
- [ ] Test tokens generated
- [ ] Order creation works
- [ ] Automatic assignment works
- [ ] Location updates work
- [ ] Tracking API works
- [ ] Concurrency tests pass

**When all checked**: ✅ **SYSTEM READY FOR PRODUCTION DEPLOYMENT**

---

**Estimated Time**: 30 minutes  
**Actual Time**: _________

**Status**: [ ] ✅ ALL TESTS PASSED / [ ] ⚠️ ISSUES FOUND

**Notes**:
______________________________________________________
______________________________________________________
______________________________________________________

---

**Next Action**: Deploy to production (see DEPLOYMENT.md)
