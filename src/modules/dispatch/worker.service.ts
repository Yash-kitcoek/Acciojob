import { Worker, Job } from 'bullmq';
import { redis } from '../../config/redis';
import { env } from '../../config/env';
import { assignmentService } from './assignment.service';
import { DispatchJobData } from './queue';
import { logger } from '../../shared/logger';

export class DispatchWorkerService {
  private worker: Worker<DispatchJobData> | null = null;
  
  start(): void {
    if (this.worker) {
      logger.warn('Dispatch worker already running');
      return;
    }
    
    this.worker = new Worker<DispatchJobData>(
      'dispatch',
      async (job: Job<DispatchJobData>) => {
        const { orderId, eventId } = job.data;
        
        logger.info('Processing dispatch job', {
          jobId: job.id,
          orderId,
          eventId,
          attemptNumber: job.attemptsMade + 1,
        });
        
        const result = await assignmentService.dispatchOrder(orderId, job.attemptsMade + 1);
        
        if (!result.success && result.reason !== 'No eligible riders within radius') {
          // Throw to trigger retry for transient failures
          throw new Error(result.reason || 'Dispatch failed');
        }
        
        return result;
      },
      {
        connection: redis,
        concurrency: env.WORKER_CONCURRENCY,
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 500 },
      }
    );
    
    this.worker.on('completed', (job) => {
      logger.info('Dispatch job completed', {
        jobId: job.id,
        result: job.returnvalue,
      });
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
