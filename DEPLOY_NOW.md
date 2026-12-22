# 🚀 Deploy to Production NOW - Fast Track

**Time to Deploy**: 60-90 minutes  
**Goal**: Live system before end of day

---

## Strategy: Deploy First, Test Production

Since local Docker setup requires manual intervention, we'll deploy directly to production using managed services. This is actually **faster and better** for the competition.

---

## Option A: Render.com (Recommended - Fastest)

### Why Render?
- ✅ Free tier available
- ✅ Auto-deploy from Git
- ✅ Built-in process management
- ✅ Easy environment variables
- ✅ HTTPS included

### Step 1: Setup MongoDB Atlas (10 min)

1. Go to https://www.mongodb.com/cloud/atlas/register
2. Sign up (free tier)
3. Create a new cluster:
   - **Provider**: AWS
   - **Region**: Mumbai (ap-south-1) for India
   - **Cluster Tier**: M0 (Free)
   - **Cluster Name**: tomato-live
4. Under "Security" → "Database Access":
   - Create user: `tomato_user`
   - Password: (auto-generate, save it!)
   - Roles: `Read and write to any database`
5. Under "Security" → "Network Access":
   - Add IP: `0.0.0.0/0` (allow from anywhere)
6. Get connection string:
   - Click "Connect" → "Connect your application"
   - Copy connection string
   - Format: `mongodb+srv://tomato_user:<password>@tomato-live.xxxxx.mongodb.net/?retryWrites=true&w=majority`
   - Replace `<password>` with your actual password

**Save this connection string!** You'll need it in Step 3.

### Step 2: Setup Redis (Upstash) (5 min)

1. Go to https://upstash.com/
2. Sign up (free tier)
3. Create Redis database:
   - **Name**: tomato-live
   - **Region**: Mumbai (closest to India)
   - **Type**: Regional
4. Copy connection details:
   - **Endpoint**: `redis-xxxxx.upstash.io`
   - **Port**: `6379`
   - **Password**: (shown on dashboard)

**Save these details!**

### Step 3: Push Code to GitHub (5 min)

```powershell
cd d:\Hackthone\AccioJob

# Initialize git (if not already)
git init

# Add all files
git add .

# Commit
git commit -m "Initial commit - Tomato Live Backend"

# Create GitHub repo (go to github.com/new)
# Then add remote
git remote add origin https://github.com/YOUR_USERNAME/tomato-live-backend.git

# Push
git branch -M main
git push -u origin main
```

### Step 4: Deploy to Render (10 min)

#### Create 3 Services:

**A. API Server (Web Service)**

1. Go to https://dashboard.render.com/
2. Click "New +" → "Web Service"
3. Connect your GitHub repo
4. Settings:
   - **Name**: `tomato-live-api`
   - **Environment**: `Node`
   - **Region**: `Singapore` (closest to India)
   - **Branch**: `main`
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm run start:api`
   - **Instance Type**: Free

5. Environment Variables (click "Advanced" → "Add Environment Variable"):
   ```
   NODE_ENV=production
   PORT=3000
   MONGODB_URI=mongodb+srv://tomato_user:<password>@tomato-live.xxxxx.mongodb.net/tomato-live?retryWrites=true&w=majority
   REDIS_HOST=redis-xxxxx.upstash.io
   REDIS_PORT=6379
   REDIS_PASSWORD=<your-redis-password>
   REDIS_TLS=true
   JWT_SECRET=tomato-live-super-secret-key-for-production-change-this-to-random-32-chars
   JWT_EXPIRES_IN=7d
   CORS_ORIGIN=*
   LOG_LEVEL=info
   LOCATION_TTL_SECONDS=15
   DISPATCH_INITIAL_RADIUS_METERS=3000
   DISPATCH_MAX_RADIUS_METERS=10000
   DISPATCH_RADIUS_INCREMENT_METERS=1000
   ETA_ASSUMED_SPEED_KMPH=20
   BULLMQ_CONCURRENCY=10
   BULLMQ_MAX_ATTEMPTS=3
   BULLMQ_BACKOFF_DELAY_MS=5000
   OUTBOX_POLL_INTERVAL_MS=1000
   OUTBOX_BATCH_SIZE=100
   ```

6. Click "Create Web Service"
7. Wait for deployment (5-10 min)
8. **Save the URL**: `https://tomato-live-api.onrender.com`

**B. Worker Service (Background Worker)**

1. Click "New +" → "Background Worker"
2. Connect same GitHub repo
3. Settings:
   - **Name**: `tomato-live-worker`
   - **Environment**: `Node`
   - **Region**: `Singapore`
   - **Branch**: `main`
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm run start:worker`
   - **Instance Type**: Free

4. Environment Variables: **Same as API Server** (copy all from above)

5. Click "Create Background Worker"

**C. Outbox Publisher (Background Worker)**

1. Click "New +" → "Background Worker"
2. Connect same GitHub repo
3. Settings:
   - **Name**: `tomato-live-outbox`
   - **Environment**: `Node`
   - **Region**: `Singapore`
   - **Branch**: `main`
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm run start:publisher`
   - **Instance Type**: Free

4. Environment Variables: **Same as API Server**

5. Click "Create Background Worker"

### Step 5: Initialize Database (5 min)

After all services are deployed, run scripts manually:

```powershell
# Generate a temporary access token for MongoDB
# We'll use Render Shell

# In Render Dashboard → tomato-live-api → Shell tab
npm run db:indexes
npm run db:seed
```

Alternatively, use MongoDB Compass:
1. Download MongoDB Compass
2. Connect using Atlas connection string
3. Run index creation manually:

```javascript
// In MongoDB Compass shell
use tomato-live

// Create indexes
db.riders.createIndex({ location: "2dsphere" })
db.riders.createIndex({ isOnline: 1, lastPingAt: 1, availableCapacityUnits: 1 })
db.assignments.createIndex({ orderId: 1 }, { unique: true })
db.assignments.createIndex({ riderId: 1, status: 1 })
db.orders.createIndex({ customerId: 1, status: 1 })
db.outbox_events.createIndex({ status: 1, createdAt: 1 })

// Seed a demo rider
db.riders.insertOne({
  name: "Raju Kumar",
  email: "raju@example.com",
  phone: "+919876543210",
  vehicleType: "BIKE",
  isOnline: true,
  availableCapacityUnits: 10,
  location: {
    type: "Point",
    coordinates: [77.5946, 12.9716]
  },
  lastPingAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date()
})

// Seed a demo customer
db.customers.insertOne({
  name: "Demo Customer",
  email: "customer@example.com",
  phone: "+919999999999",
  createdAt: new Date(),
  updatedAt: new Date()
})
```

### Step 6: Test Production API (5 min)

```powershell
# Health check
curl https://tomato-live-api.onrender.com/health/ready

# Expected: {"status":"ready","mongodb":"connected","redis":"connected",...}
```

**✅ If you see this, your production system is LIVE!**

---

## Option B: Railway.app (Alternative)

### Step 1: Setup MongoDB Atlas (Same as Option A)

### Step 2: Deploy to Railway (15 min)

1. Go to https://railway.app/
2. Sign up with GitHub
3. Click "New Project" → "Deploy from GitHub repo"
4. Select your `tomato-live-backend` repo
5. Railway will auto-detect Node.js

**Service 1: API**
- Name: `api`
- Start Command: `npm run build && npm run start:api`
- Add all environment variables from Option A
- Expose port 3000
- Generate domain

**Service 2: Worker**
- Add new service from same repo
- Name: `worker`
- Start Command: `npm run build && npm run start:worker`
- Same environment variables

**Service 3: Outbox**
- Add new service from same repo
- Name: `outbox`
- Start Command: `npm run build && npm run start:publisher`
- Same environment variables

**Add Redis Plugin**:
- Click "New" → "Database" → "Add Redis"
- Railway will auto-inject `REDIS_URL`
- Update your env vars to use it

---

## Option C: DigitalOcean App Platform

1. Go to https://cloud.digitalocean.com/apps
2. Create new app from GitHub
3. Add 3 components:
   - Web Service (API)
   - Worker (dispatch)
   - Worker (outbox)
4. Configure environment variables
5. Deploy

---

## Post-Deployment Checklist

### 1. Verify Services Running
```powershell
# Health check
curl https://your-api-url.com/health/ready

# Should return:
# {"status":"ready","mongodb":"connected","redis":"connected"}
```

### 2. Generate Production Tokens
```powershell
# Locally, run:
npm run generate-tokens

# Use these tokens to test production API
```

### 3. Test Order Flow
```powershell
# Create order (use customerToken from generate-tokens)
curl -X POST https://your-api-url.com/api/orders \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <CUSTOMER_TOKEN>" \
  -d "{\"pickupLocation\":{\"type\":\"Point\",\"coordinates\":[77.5946,12.9716]},\"dropoffLocation\":{\"type\":\"Point\",\"coordinates\":[77.61,12.98]},\"capacityUnits\":1}"

# Check order was assigned (should happen in <2 seconds)
curl https://your-api-url.com/api/orders/<ORDER_ID> \
  -H "Authorization: Bearer <CUSTOMER_TOKEN>"
```

### 4. Monitor Logs
- Render: Dashboard → Service → Logs tab
- Railway: Dashboard → Service → Deployments → Logs
- DigitalOcean: Console → App → Logs

### 5. Test WebSocket
```javascript
// In browser console at your-api-url.com
const socket = io('https://your-api-url.com', {
  auth: { token: 'YOUR_CUSTOMER_TOKEN' }
});

socket.on('connect', () => console.log('Connected!'));
socket.emit('subscribe-order', { orderId: 'YOUR_ORDER_ID' });
socket.on('location-update', (data) => console.log('Location:', data));
```

---

## Production URLs to Save

After deployment, save these URLs:

```
API Base URL: https://tomato-live-api.onrender.com
Health Check: https://tomato-live-api.onrender.com/health/ready
WebSocket: wss://tomato-live-api.onrender.com

MongoDB Atlas: mongodb+srv://tomato-live.xxxxx.mongodb.net
Redis Upstash: redis-xxxxx.upstash.io

GitHub Repo: https://github.com/YOUR_USERNAME/tomato-live-backend
```

**Copy these into your competition submission!**

---

## Troubleshooting Production

### Service won't start
**Check**: Render/Railway logs for errors
**Common**: Missing environment variables

### "Cannot connect to MongoDB"
**Check**: 
1. IP whitelist in Atlas (should be 0.0.0.0/0)
2. Connection string format
3. User permissions

### "Redis connection failed"
**Check**:
1. REDIS_TLS=true for Upstash
2. REDIS_PASSWORD correct
3. Endpoint format (host:port)

### Worker not processing jobs
**Check**:
1. Worker service deployed and running
2. Redis connection working
3. Logs for errors

### No riders found
**Check**:
1. Indexes created in MongoDB
2. At least one rider seeded with isOnline=true
3. lastPingAt within last 15 seconds

---

## Competition Submission Checklist

After production deployment:

- [ ] API health check returns 200 OK
- [ ] Can create orders via API
- [ ] Orders get assigned within 2 seconds
- [ ] WebSocket connects successfully
- [ ] Location updates work
- [ ] GitHub repo public with README
- [ ] Live demo URL documented
- [ ] Environment variables documented (without secrets!)
- [ ] AI usage disclosed in README

---

## Next Steps

1. **TODAY**: Deploy to production (60-90 min) ← **DO THIS NOW**
2. **Tomorrow**: Test production thoroughly
3. **Dec 24**: Create simple demo frontend (optional)
4. **Dec 25**: Final polish and documentation
5. **Dec 26**: Submit before 23:59 IST

---

## Fast Track Summary

```
1. MongoDB Atlas (10 min) → Get connection string
2. Upstash Redis (5 min) → Get connection details
3. Push to GitHub (5 min)
4. Deploy to Render (30 min) → 3 services
5. Create indexes (5 min) → MongoDB Compass
6. Test production (10 min) → Health + order flow
```

**Total Time**: ~65 minutes to live production system!

---

**🚀 START NOW**: Go to https://www.mongodb.com/cloud/atlas/register
