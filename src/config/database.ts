import mongoose from 'mongoose';
import { env } from './env';
import { logger } from '../shared/logger';

export async function connectDatabase(): Promise<void> {
  try {
    await mongoose.connect(env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
    });
    logger.info('✅ MongoDB connected successfully');
    
    // Verify replica set for transactions
    // `hello` needs no admin privileges, unlike serverStatus, so it works for Atlas users
    const hello = await mongoose.connection.db!.command({ hello: 1 });
    
    if (!hello.setName) {
      logger.warn('⚠️  MongoDB is not running as a replica set - transactions will fail');
    } else {
      logger.info(`✅ MongoDB replica set: ${hello.setName}`);
    }
  } catch (error) {
    logger.error('❌ MongoDB connection failed:', error);
    throw error;
  }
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
