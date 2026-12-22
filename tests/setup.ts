import { beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { redis } from '../src/config/redis';

beforeAll(async () => {
  // Use test database
  const testMongoUri = process.env.MONGODB_URI?.replace('/tomato_live', '/tomato_live_test') || 
    'mongodb://localhost:27017/tomato_live_test?replicaSet=rs0';
  
  await mongoose.connect(testMongoUri);
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});
