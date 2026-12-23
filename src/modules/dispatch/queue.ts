import { Queue } from 'bullmq';
import { redis } from '../../config/redis';
import { env } from '../../config/env';

export interface DispatchJobData {
  orderId: string;
  eventId: string;
}

/** One job per order at a time: adding it again while it waits or runs does nothing. */
export const dispatchJobId = (orderId: string) => `dispatch-${orderId}`;

/** Orders ready before the first moment stopped searching by themselves; before the second, for good. */
export const gaveUpBefore = () => new Date(Date.now() - env.DISPATCH_GIVE_UP_MINUTES * 60000);
export const abandonedBefore = () => new Date(Date.now() - env.DISPATCH_ABANDON_HOURS * 3600000);

/** Counts jobs that ran again because their worker stopped answering. */
export const STALLED_COUNT_KEY = 'dispatch:stalled-jobs';

export const dispatchQueue = new Queue<DispatchJobData>('dispatch', {
  connection: redis,
  defaultJobOptions: {
    attempts: env.DISPATCH_RETRY_ATTEMPTS,
    backoff: {
      type: 'exponential',
      delay: env.DISPATCH_RETRY_BACKOFF_MS,
    },
    // Finished jobs must go, or their id would block the next dispatch of the same order
    removeOnComplete: true,
    removeOnFail: true,
  },
});
