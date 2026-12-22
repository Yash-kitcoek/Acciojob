// Runs before anything reads the environment: each parallel Vitest worker gets its own
// database and Redis index, so test files cannot see each other's data.
const pool = process.env.VITEST_POOL_ID ?? '1';
process.env.MONGODB_URI = `mongodb://localhost:27017/tomato_live_test_${pool}?replicaSet=rs0`;
process.env.REDIS_URL = `redis://localhost:6379/${pool}`;
