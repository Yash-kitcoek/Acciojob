# Deployment Guide - Tomato Live Backend

## Table of Contents
1. [Prerequisites](#prerequisites)
2. [Local Testing](#local-testing)
3. [Production Deployment](#production-deployment)
4. [Environment Variables](#environment-variables)
5. [Monitoring & Health Checks](#monitoring--health-checks)
6. [Troubleshooting](#troubleshooting)

---

## Prerequisites

### Required Services
- **Node.js**: v18+ (LTS recommended)
- **MongoDB**: v6.0+ with Replica Set enabled
- **Redis**: v7.0+ (for BullMQ)
- **npm**: v9+

### Local Development Tools
- MongoDB Compass (optional, for database inspection)
- Redis Commander (optional, for queue inspection)
- Postman/Thunder Client (for API testing)

---

## Local Testing

### Step 1: Install Dependencies
```bash
npm install
```

### Step 2: Setup MongoDB Replica Set

#### Option A: Local MongoDB (Windows)
```powershell
# Start MongoDB with replica set
mongod --replSet rs0 --dbpath C:\data\db --port 27017

# In another terminal, initialize replica set
mongosh
> rs.initiate()
> rs.status()  # Verify it's PRIMARY
```

#### Option B: Docker MongoDB (Recommended)
```bash
docker run -d --name mongo-tomato \
  -p 27017:27017 \
  mongo:6.0 --replSet rs0

docker exec -it mongo-tomato mongosh --eval "rs.initiate()"
```

### Step 3: Start Redis
```powershell
# Option A: Windows native
redis-server

# Option B: Docker
docker run -d --name redis-tomato -p 6379:6379 redis:7-alpine
```

### Step 4: Configure Environment
```bash
# Copy example and edit values
copy .env.example .env

# Verify MongoDB connection string includes replica set
# MONGODB_URI=mongodb://localhost:27017/tomato-live?replicaSet=rs0
```

### Step 5: Create Database Indexes
```bash
npm run db:indexes
```

Expected output:
```
✓ Created 2dsphere index on riders.location
✓ Created unique index on assignments.orderId
✓ Created compound index on riders status
```

### Step 6: Seed Demo Data (Optional)
```bash
npm run db:seed
```

Creates:
- 5 demo riders at different locations
- 1 demo customer
- 1 pending order

### Step 7: Start All Services

**Terminal 1 - API Server:**
```bash
npm run dev:api
```
Access: http://localhost:3000

**Terminal 2 - Worker Process:**
```bash
npm run dev:worker
```
Processes: Order dispatch queue

**Terminal 3 - Outbox Publisher:**
```bash
npm run dev:publisher
```
Publishes: Outbox events to BullMQ

### Step 8: Verify Health Checks
```bash
# Liveness check
curl http://localhost:3000/health/live

# Readiness check (verifies MongoDB + Redis)
curl http://localhost:3000/health/ready
```

### Step 9: Run Concurrency Tests
```bash
npm run test:concurrency
```

Expected results:
- ✓ 100 concurrent dispatches - no duplicate assignments
- ✓ Capacity competition - atomic reservation prevents overbooking
- ✓ All tests pass with no race conditions

---

## Production Deployment

### Architecture Overview
```
[Load Balancer]
       |
   [API Servers] (multiple instances)
       |
   [Worker Nodes] (at least 2 for HA)
       |
   [Outbox Publishers] (at least 1)
       |
  +----+----+
  |         |
[MongoDB]  [Redis]
(Replica)  (Managed)
```

### Recommended Hosting Options

#### Option 1: Traditional VPS (DigitalOcean, Linode, AWS EC2)
**API Servers (2+ instances):**
- 2 vCPU, 4GB RAM each
- PM2 for process management
- Nginx reverse proxy + load balancer

**Worker Nodes (2+ instances):**
- 2 vCPU, 4GB RAM each
- PM2 for process management
- Concurrency: 10 workers per instance

**Outbox Publisher (1-2 instances):**
- 1 vCPU, 2GB RAM each
- PM2 for process management

#### Option 2: Serverless/Managed (Render, Railway, Fly.io)
**Services to Deploy:**
1. **Web Service**: API + Socket.IO (port 3000)
2. **Background Worker**: Worker process
3. **Background Job**: Outbox publisher

#### Option 3: Container Orchestration (Kubernetes, Docker Swarm)
See `k8s/` directory for manifests (to be created if needed)

### Database Services

#### MongoDB Atlas (Recommended for Production)
```
1. Create M10+ cluster with replica set (3 nodes minimum)
2. Enable auto-scaling
3. Configure IP whitelist
4. Create database user with read/write permissions
5. Copy connection string with replica set parameters
```

Connection string format:
```
mongodb+srv://user:pass@cluster.mongodb.net/tomato-live?retryWrites=true&w=majority
```

#### Redis Cloud/Upstash (Recommended)
```
1. Create Redis instance (1GB+ memory)
2. Enable persistence (AOF + RDB)
3. Copy connection details (host, port, password)
```

### Process Management with PM2

**ecosystem.config.js:**
```javascript
module.exports = {
  apps: [
    {
      name: 'tomato-api',
      script: 'dist/server.js',
      instances: 'max',
      exec_mode: 'cluster',
      env: {
        NODE_ENV: 'production',
        PORT: 3000
      }
    },
    {
      name: 'tomato-worker',
      script: 'dist/worker.js',
      instances: 2,
      exec_mode: 'cluster',
      env: {
        NODE_ENV: 'production'
      }
    },
    {
      name: 'tomato-outbox',
      script: 'dist/events/outbox-publisher.js',
      instances: 1,
      env: {
        NODE_ENV: 'production'
      }
    }
  ]
};
```

Deploy commands:
```bash
# Build
npm run build

# Start all services
pm2 start ecosystem.config.js

# Monitor
pm2 monit

# View logs
pm2 logs

# Save config for auto-restart
pm2 save
pm2 startup
```

### Nginx Configuration (Reverse Proxy)

**/etc/nginx/sites-available/tomato-live:**
```nginx
upstream tomato_api {
  least_conn;
  server localhost:3000;
  server localhost:3001;  # If running multiple API instances
}

server {
  listen 80;
  server_name api.tomato-live.com;

  client_max_body_size 10M;

  location / {
    proxy_pass http://tomato_api;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection 'upgrade';
    proxy_set_header Host $host;
    proxy_cache_bypass $http_upgrade;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }

  # WebSocket support
  location /socket.io/ {
    proxy_pass http://tomato_api;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_cache_bypass $http_upgrade;
    proxy_read_timeout 86400s;
    proxy_send_timeout 86400s;
  }
}
```

Enable and restart:
```bash
sudo ln -s /etc/nginx/sites-available/tomato-live /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl restart nginx
```

---

## Environment Variables

### Complete Production .env

```bash
# Application
NODE_ENV=production
PORT=3000
LOG_LEVEL=info

# Database
MONGODB_URI=mongodb+srv://user:pass@cluster.mongodb.net/tomato-live?retryWrites=true&w=majority

# Redis
REDIS_HOST=redis-12345.cloud.redislabs.com
REDIS_PORT=12345
REDIS_PASSWORD=your-redis-password
REDIS_TLS=true

# JWT Authentication
JWT_SECRET=your-super-secret-jwt-key-min-32-chars-long
JWT_EXPIRES_IN=7d

# CORS
CORS_ORIGIN=https://tomato-live.com,https://admin.tomato-live.com

# Business Logic
LOCATION_TTL_SECONDS=15
DISPATCH_INITIAL_RADIUS_METERS=3000
DISPATCH_MAX_RADIUS_METERS=10000
DISPATCH_RADIUS_INCREMENT_METERS=1000
ETA_ASSUMED_SPEED_KMPH=20

# BullMQ
BULLMQ_CONCURRENCY=10
BULLMQ_MAX_ATTEMPTS=3
BULLMQ_BACKOFF_DELAY_MS=5000

# Outbox Publisher
OUTBOX_POLL_INTERVAL_MS=1000
OUTBOX_BATCH_SIZE=100
```

### Security Best Practices
- **Never commit .env** (already in .gitignore)
- Use secrets management (AWS Secrets Manager, HashiCorp Vault)
- Rotate JWT_SECRET monthly in production
- Use TLS for MongoDB and Redis connections
- Restrict MongoDB IP whitelist to known servers

---

## Monitoring & Health Checks

### Health Endpoints

**Liveness Probe:**
```bash
GET /health/live
Response: { status: 'ok', timestamp: '...' }
```

**Readiness Probe:**
```bash
GET /health/ready
Response: {
  status: 'ready',
  mongodb: 'connected',
  redis: 'connected',
  timestamp: '...'
}
```

### Kubernetes Health Check Example
```yaml
livenessProbe:
  httpGet:
    path: /health/live
    port: 3000
  initialDelaySeconds: 30
  periodSeconds: 10

readinessProbe:
  httpGet:
    path: /health/ready
    port: 3000
  initialDelaySeconds: 5
  periodSeconds: 5
```

### Monitoring Metrics to Track

**Application Metrics:**
- Request rate (req/sec)
- Response time (p50, p95, p99)
- Error rate (%)
- WebSocket connections (active count)

**Business Metrics:**
- Orders dispatched per minute
- Average dispatch latency (order created → rider assigned)
- Rider utilization (%)
- Failed assignments (count)

**Infrastructure Metrics:**
- CPU usage (%)
- Memory usage (%)
- MongoDB replica set health
- Redis memory usage
- BullMQ queue depth

### Recommended Monitoring Tools
- **APM**: New Relic, Datadog, or Elastic APM
- **Logs**: Winston → Elasticsearch/Loki
- **Metrics**: Prometheus + Grafana
- **Alerts**: PagerDuty, Opsgenie

### Critical Alerts

1. **High Priority:**
   - MongoDB replica set unhealthy
   - Redis connection lost
   - Dispatch queue depth > 1000
   - Error rate > 5%
   - API response time p99 > 2s

2. **Medium Priority:**
   - Worker process crashed
   - Outbox publisher stopped
   - Dispatch success rate < 95%
   - Rider location updates delayed > 30s

---

## Troubleshooting

### Common Issues

#### 1. "MongoServerError: Transaction numbers are only allowed on a replica set member"

**Cause**: MongoDB not running as replica set

**Solution:**
```bash
# Stop MongoDB
mongod --shutdown

# Start with replica set
mongod --replSet rs0 --dbpath C:\data\db

# Initialize
mongosh
> rs.initiate()
```

#### 2. "No riders found within search radius"

**Cause**: Missing 2dsphere index or no riders with fresh locations

**Solution:**
```bash
# Recreate indexes
npm run db:indexes

# Check rider locations
mongosh
> use tomato-live
> db.riders.find({ isOnline: true }).pretty()

# Update a rider's location
> db.riders.updateOne(
  { email: "rider@example.com" },
  {
    $set: {
      location: { type: "Point", coordinates: [77.5946, 12.9716] },
      lastPingAt: new Date(),
      isOnline: true
    }
  }
)
```

#### 3. "Duplicate assignment error"

**Expected Behavior**: This is correctly prevented by unique index

**Verify:**
```bash
mongosh
> db.assignments.getIndexes()
# Should see: { orderId: 1 } with unique: true
```

#### 4. Worker not processing jobs

**Check Worker Logs:**
```bash
pm2 logs tomato-worker
```

**Check Redis Connection:**
```bash
redis-cli ping
# Should return: PONG
```

**Check Queue Status:**
```bash
# In Redis CLI
redis-cli
> KEYS bull:dispatch:*
> LLEN bull:dispatch:waiting
```

#### 5. WebSocket connection fails

**Check CORS:**
```bash
# .env should include frontend origin
CORS_ORIGIN=https://your-frontend.com
```

**Test Connection:**
```javascript
// In browser console
const socket = io('https://api.tomato-live.com', {
  auth: { token: 'your-jwt-token' }
});
socket.on('connect', () => console.log('Connected!'));
```

#### 6. High Memory Usage

**Cause**: Too many concurrent workers or large outbox backlog

**Solution:**
```bash
# Reduce worker concurrency in .env
BULLMQ_CONCURRENCY=5

# Check outbox backlog
mongosh
> db.outbox_events.countDocuments({ status: 'PENDING' })

# If backlog too large, scale outbox publisher
pm2 scale tomato-outbox 2
```

---

## Performance Optimization

### Database Indexes (Already Created)
```javascript
// Critical for performance
db.riders.createIndex({ location: "2dsphere" })
db.riders.createIndex({ isOnline: 1, lastPingAt: 1, availableCapacityUnits: 1 })
db.assignments.createIndex({ orderId: 1 }, { unique: true })
db.assignments.createIndex({ riderId: 1, status: 1 })
db.outbox_events.createIndex({ status: 1, createdAt: 1 })
```

### Caching Strategy
- Cache rider locations in Redis (TTL: 15s)
- Cache active assignments per rider
- Cache customer auth tokens (JWT already stateless)

### Horizontal Scaling
- API servers: scale to 4-8 instances behind load balancer
- Workers: scale to 4-6 instances (10 concurrency each = 40-60 parallel dispatches)
- MongoDB: use sharding if > 100M documents

---

## Submission Checklist for India AI Open

- [ ] Code pushed to GitHub/GitLab
- [ ] README.md complete with setup instructions
- [ ] Live demo deployed and accessible
- [ ] Environment variables documented
- [ ] Database indexes created
- [ ] Concurrency tests passing
- [ ] Health checks returning 200 OK
- [ ] WebSocket tracking functional
- [ ] API endpoints documented
- [ ] AI usage log in README
- [ ] Submission before **26 Dec 2026 23:59 IST**

---

## Support Contacts

**Competition Support:**
- Email: support@acciojob.com
- Dashboard: https://acciojob.com/dashboard

**Technical Issues:**
- MongoDB: https://www.mongodb.com/docs/
- Redis: https://redis.io/docs/
- BullMQ: https://docs.bullmq.io/

---

**Last Updated**: Dec 21, 2026
**System Status**: Production Ready ✅
