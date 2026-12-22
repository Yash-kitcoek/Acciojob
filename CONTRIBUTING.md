# Contributing to Tomato Live

## Development Workflow

### Prerequisites
- Node.js 20+
- MongoDB 6+ (must be configured as replica set)
- Redis 7+
- Git

### Local MongoDB Replica Set Setup

If you don't have a replica set configured:

**Windows (PowerShell):**
```powershell
# Create data directory
New-Item -ItemType Directory -Force -Path C:\data\db

# Start MongoDB as replica set
mongod --replSet rs0 --port 27017 --dbpath C:\data\db

# In another terminal, initialize
mongosh
> rs.initiate()
> rs.status()  # Verify it's running
```

**macOS/Linux:**
```bash
# Create data directory
mkdir -p /data/db

# Start MongoDB as replica set
mongod --replSet rs0 --port 27017 --dbpath /data/db

# In another terminal, initialize
mongosh
> rs.initiate()
> rs.status()
```

### Installation

```bash
npm install
```

### Database Setup

```bash
# Create indexes
npm run db:indexes

# Seed demo data
npm run db:seed
```

### Running the System

You need **three separate terminal windows**:

**Terminal 1 - API Server:**
```bash
npm run dev:api
```

**Terminal 2 - Worker:**
```bash
npm run dev:worker
```

**Terminal 3 - Outbox Publisher:**
```bash
npm run dev:publisher
```

### Code Style

```bash
# Lint
npm run lint

# Format
npm run format
```

### Testing

```bash
# All tests
npm test

# Watch mode
npm run test:watch

# Concurrency tests only
npm run test:concurrency
```

## Project Structure

```
tomato-live/
├── src/
│   ├── config/           # Environment, DB, Redis config
│   ├── middleware/       # Auth, validation, error handling
│   ├── modules/
│   │   ├── orders/       # Order management
│   │   ├── riders/       # Rider location & availability
│   │   ├── dispatch/     # Assignment logic & worker
│   │   ├── tracking/     # Real-time tracking gateway
│   │   └── health/       # Health check endpoints
│   ├── events/           # Outbox pattern
│   ├── shared/           # Types, errors, logger
│   ├── app.ts            # Express app factory
│   ├── server.ts         # API server entry point
│   └── worker.ts         # Worker process entry point
├── scripts/              # DB scripts
├── tests/                # Test suites
├── README.md
├── ARCHITECTURE.md
└── SPEC.md
```

## Making Changes

1. **Create a branch**
   ```bash
   git checkout -b feature/your-feature
   ```

2. **Make changes**
   - Write code
   - Add tests
   - Update docs

3. **Test thoroughly**
   ```bash
   npm test
   npm run test:concurrency
   ```

4. **Commit with clear messages**
   ```bash
   git commit -m "feat: add order cancellation endpoint"
   ```

5. **Push and create PR**
   ```bash
   git push origin feature/your-feature
   ```

## Commit Message Convention

- `feat:` - New feature
- `fix:` - Bug fix
- `docs:` - Documentation only
- `test:` - Adding or updating tests
- `refactor:` - Code change that neither fixes a bug nor adds a feature
- `chore:` - Changes to build process or auxiliary tools

## AI-Assisted Development

If you use AI tools (GitHub Copilot, ChatGPT, Claude, etc.):

1. **Review every suggestion** - Don't blindly accept
2. **Test the code** - Write tests for AI-generated code
3. **Document usage** - Add entry to AI usage log in README
4. **Understand the code** - Be able to explain what it does

## Common Issues

### "MongoError: Transaction numbers are only allowed on a replica set member"

**Solution**: Your MongoDB is not configured as a replica set. See setup instructions above.

### "Redis connection refused"

**Solution**: Make sure Redis is running:
```bash
# Windows (if using MSI installer)
redis-server

# macOS
brew services start redis

# Linux
sudo systemctl start redis
```

### Worker not processing jobs

**Solution**: Check all three processes are running:
- API server (port 4000)
- Worker process
- Outbox publisher

## Questions?

Open an issue or contact the maintainer.
