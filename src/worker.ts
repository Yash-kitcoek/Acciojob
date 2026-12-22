import { connectDatabase, disconnectDatabase } from './config/database';
import { disconnectRedis } from './config/redis';
import { dispatchWorkerService } from './modules/dispatch/worker.service';
import { logger } from './shared/logger';

async function startWorker() {
  try {
    // Connect to database
    await connectDatabase();
    
    // Start worker
    dispatchWorkerService.start();
    
    logger.info('✅ Worker process running');
    
    // Graceful shutdown
    const shutdown = async () => {
      logger.info('Shutting down worker...');
      
      await dispatchWorkerService.stop();
      await disconnectDatabase();
      await disconnectRedis();
      
      process.exit(0);
    };
    
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    logger.error('Failed to start worker:', error);
    process.exit(1);
  }
}

startWorker();
