# ⚡ Tomato Live - Quick Start Guide

## 🎯 Goal

Get the Tomato Live backend running locally in **under 10 minutes**.

---

## ✅ Prerequisites

Before starting, ensure you have:
- [ ] **Node.js 20+** installed → `node --version`
- [ ] **MongoDB 6+** installed → `mongod --version`
- [ ] **Redis 7+** installed → `redis-server --version`

---

## 🚀 Setup Steps

### Step 1: Install Dependencies (2 minutes)

```bash
npm install
```

Expected output: Dependencies installed successfully

---

### Step 2: Setup MongoDB Replica Set (3 minutes)

MongoDB **MUST** run as a replica set for transactions to work.

#### Windows (PowerShell):
```powershell
# Terminal 1 - Start MongoDB
mongod --replSet rs0 --port 27017 --dbpath C:\data\db

# Terminal 2 - Initialize replica set
mongosh
> rs.initiate()
> rs.status()  # Should show "stateStr": "PRIMARY"
> exit
```

#### macOS/Linux:
```bash
# Terminal 1 - Start MongoDB
mongod --replSet rs0 --port 27017 --dbpath /data/db

# Terminal 2 - Initialize replica set
mongosh
> rs.initiate()
> rs.status()  # Should show "stateStr": "PRIMARY"
> exit
```

✅ **Checkpoint**: `rs.status()` shows replica set is running

---

### Step 3: Start Redis (1 minute)

#### Windows:
```bash
redis-server
```

#### macOS:
```bash
brew services start redis
# Or manually: redis-server
```

#### Linux:
```bash
sudo systemctl start redis
# Or manually: redis-server
```

✅ **Checkpoint**: Redis responds to `redis-cli ping` → returns `PONG`

---

### Step 4: Create Database Indexes (1 minute)

```bash
npm run db:indexes
```

Expected output:
```
✅ All indexes created successfully
Rider indexes: [ '_id_', 'location_2dsphere', ... ]
Assignment indexes: [ '_id_', 'orderId_1' ]
```

---

### Step 5: Seed Demo Data (1 minute)

```bash
npm run db:seed
```

Expected output:
```
✅ Created 3 riders
✅ Created demo order
Phone: +919876543210, Password: demo123
```

---

### Step 6: Run All Processes (1 minute)

**You need 3 separate terminals:**

#### Terminal 1 - API Server
```bash
npm run dev:api
```
Wait for: `✅ API server running on port 4000`

#### Terminal 2 - Worker
```bash
npm run dev:worker
```
Wait for: `✅ Worker process running`

#### Terminal 3 - Outbox Publisher
```bash
npm run dev:publisher
```
Wait for: `✅ Outbox publisher started`

---

### Step 7: Verify It Works (1 minute)

#### Test 1: Health Check
```bash
curl http://localhost:4000/health/ready
```

Expected:
```json
{
  "status": "ready",
  "checks": {
    "database": "ok",
    "redis": "ok"
  }
}
```

#### Test 2: Run Concurrency Tests
```bash
npm run test:concurrency
```

Expected:
```
✅ Duplicate prevention test passed
✅ Capacity safety test passed
```

---

## 🎉 Success!

You now have:
- ✅ API server running (http://localhost:4000)
- ✅ Worker processing dispatch jobs
- ✅ Outbox publisher ensuring reliable events
- ✅ Database with demo data
- ✅ Concurrency tests passing

---

## 🔥 Quick Demo

### Scenario: Order Dispatch Flow

1. **Mark order ready** (simulates restaurant action):
```bash
# This requires a JWT token - see README for auth setup
# Or manually in MongoDB:
mongosh tomato_live
> db.orders.updateOne(
  { _id: ObjectId('673d4f8e1234567890abc001') },
  { $set: { status: 'READY_FOR_DISPATCH' } }
)
```

2. **Watch worker log** - should show:
```
Processing dispatch job
Order assigned successfully
```

3. **Check assignment**:
```bash
mongosh tomato_live
> db.assignments.find().pretty()
```

Should see one assignment with `orderId` and `riderId`.

---

## 📖 What to Read Next

1. **README.md** - Full API documentation
2. **ARCHITECTURE.md** - System design explained
3. **SPEC.md** - Requirements reference
4. **CONTRIBUTING.md** - Development guide

---

## ❓ Troubleshooting

### "Transaction numbers are only allowed on a replica set member"

**Problem**: MongoDB not running as replica set  
**Solution**: Follow Step 2 carefully - must run `rs.initiate()`

### "Redis connection refused"

**Problem**: Redis not running  
**Solution**: Start Redis (`redis-server`)

### Worker not processing jobs

**Problem**: Not all 3 processes running  
**Solution**: Check all 3 terminals are active:
- API server (port 4000)
- Worker
- Outbox publisher

### "No eligible riders"

**Problem**: No riders online or no fresh location  
**Solution**: Check seed data:
```bash
mongosh tomato_live
> db.riders.find({ isOnline: true }).pretty()
```

---

## 🚀 Deploy to Production

See **README.md** section "Deployment" for:
- MongoDB Atlas setup
- Redis managed instance
- Hosting configuration
- Environment variables

---

## 📞 Need Help?

1. Check the error message carefully
2. Review CONTRIBUTING.md "Common Issues"
3. Ensure all prerequisites installed
4. Verify MongoDB is a replica set: `rs.status()`

---

**Ready to build?** The system is now running and ready for development! 🎯
