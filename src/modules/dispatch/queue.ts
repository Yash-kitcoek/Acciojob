import { Queue } from 'bullmq';
import { redis } from '../../config/redis';
import { env } from '../../config/env';

export interface DispatchJobData {
  orderId: string;
  eventId: string;
}

export const dispatchQueue = new Queue<DispatchJobData>('dispatch', {
  connection: redis,
  defaultJobOptions: {
    attempts: env.DISPATCH_RETRY_ATTEMPTS,
    backoff: {
      type: 'exponential',
      delay: env.DISPATCH_RETRY_BACKOFF_MS,
    },
    removeOnComplete: {
      count: 1000,
      age: 24 * 3600, // 24 hours
    },
    removeOnFail: {
      count: 5000,
      age: 7 * 24 * 3600, // 7 days
    },
  },
});
