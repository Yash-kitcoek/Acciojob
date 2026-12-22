import { createServer } from 'http';
import { createApp } from './app';
import { connectDatabase, disconnectDatabase } from './config/database';
import { disconnectRedis } from './config/redis';
import { trackingHub } from './modules/tracking/tracking.hub';
import { logger } from './shared/logger';
import { env } from './config/env';

async function startServer() {
  try {
    // Connect to database
    await connectDatabase();
    
    // Create Express app
    const app = createApp();
    
    // Create HTTP server
    const httpServer = createServer(app);
    
    // Start listening
    httpServer.listen(env.PORT, () => {
      logger.info(`✅ API server running on port ${env.PORT}`);
      logger.info(`Environment: ${env.NODE_ENV}`);
      logger.info(`Health check: http://localhost:${env.PORT}/health/ready`);
    });
    
    // Graceful shutdown
    const shutdown = async () => {
      logger.info('Shutting down server...');
      
      // Tracking streams never end by themselves, so end them or the server cannot close
      const closed = new Promise((resolve) => httpServer.close(resolve));
      await trackingHub.close();
      httpServer.closeIdleConnections();
      await closed;
      logger.info('HTTP server closed');
      
      await disconnectDatabase();
      await disconnectRedis();
      
      process.exit(0);
    };
    
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

startServer();
