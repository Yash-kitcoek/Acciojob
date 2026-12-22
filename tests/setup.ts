import { beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { env } from '../src/config/env';
import { redis } from '../src/config/redis';

beforeAll(async () => {
  await mongoose.connect(env.MONGODB_URI);
  // Wait for the unique and 2dsphere indexes the tests rely on
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});
