import mongoose from 'mongoose';
import { env } from './env';
import { logger } from '../shared/logger';

/**
 * Connects, or throws when this database could not keep orders safe: accepting an offer needs
 * transactions, and one rider per order needs the unique indexes.
 */
export async function connectDatabase(uri = env.MONGODB_URI): Promise<void> {
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
    if (!(await hasTransactions())) {
      throw new Error('MongoDB must run as a replica set, because orders depend on transactions');
    }
    // Mongoose starts creating missing indexes by itself; this waits, and fails if one cannot be
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    logger.info('✅ MongoDB connected, indexes ready');
  } catch (error) {
    logger.error('❌ MongoDB connection failed:', error);
    throw error;
  }
}

/** Also serves as the health check. `hello` needs no admin rights, so it works on Atlas. */
export async function hasTransactions(): Promise<boolean> {
  const hello = await mongoose.connection.db!.command({ hello: 1 });
  return Boolean(hello.setName);
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect();
  logger.info('MongoDB disconnected');
}

mongoose.connection.on('error', (error) => {
  logger.error('MongoDB connection error:', error);
});

mongoose.connection.on('disconnected', () => {
  logger.warn('MongoDB disconnected');
});
