import { Worker, Job, DelayedError } from 'bullmq';
import { redis } from '../../config/redis';
import { env } from '../../config/env';
import { offerService } from './offer.service';
import { DispatchJobData, STALLED_COUNT_KEY } from './queue';
import { logger } from '../../shared/logger';

const MAX_RETRY_DELAY_MS = 30000;

export class DispatchWorkerService {
  private worker: Worker<DispatchJobData> | null = null;
  
  start(): void {
    if (this.worker) {
      logger.warn('Dispatch worker already running');
      return;
    }
    
    this.worker = new Worker<DispatchJobData>(
      'dispatch',
      async (job: Job<DispatchJobData>, token?: string) => {
        const { orderId, eventId } = job.data;
        
        logger.info('Processing dispatch job', {
          jobId: job.id,
          orderId,
          eventId,
          attemptNumber: job.attemptsStarted,
        });
        
        const result = await offerService.dispatchOrder(orderId, job.attemptsStarted);
        
        if (result.retry) {
          // Re-delay instead of throwing: a ready order must keep waiting for a rider
          // until it is assigned or cancelled, not fail after a fixed number of attempts.
          const delay = Math.min(
            env.DISPATCH_RETRY_BACKOFF_MS * 2 ** (job.attemptsStarted - 1),
            MAX_RETRY_DELAY_MS
          );
          logger.warn('Dispatch will be retried', { orderId, reason: result.reason, delay });
          await job.moveToDelayed(Date.now() + delay, token);
          throw new DelayedError();
        }
        
        return result.reason;
      },
      {
        connection: redis,
        concurrency: env.WORKER_CONCURRENCY,
      }
    );
    
    this.worker.on('completed', (job) => {
      logger.info('Dispatch job completed', {
        jobId: job.id,
        result: job.returnvalue,
        // The wait of a job that ran more than once includes its planned delays
        attempts: job.attemptsStarted,
        waitedMs: (job.processedOn ?? 0) - job.timestamp,
        tookMs: (job.finishedOn ?? 0) - (job.processedOn ?? 0),
      });
    });
    
    // Its worker died or froze, so the job runs again. dispatchOrder makes that harmless.
    this.worker.on('stalled', (jobId) => {
      logger.warn('Dispatch job stalled and will run again', { jobId });
      redis.incr(STALLED_COUNT_KEY).catch(() => {});
    });
    
    this.worker.on('failed', (job, error) => {
      logger.error('Dispatch job failed', {
        jobId: job?.id,
        orderId: job?.data.orderId,
        error: error.message,
        attemptsMade: job?.attemptsMade,
      });
    });
    
    logger.info('✅ Dispatch worker started', { concurrency: env.WORKER_CONCURRENCY });
  }
  
  async stop(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
      this.worker = null;
      logger.info('Dispatch worker stopped');
    }
  }
}

export const dispatchWorkerService = new DispatchWorkerService();
