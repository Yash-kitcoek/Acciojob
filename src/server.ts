import { createServer } from 'http';
import { createApp } from './app';
import { connectDatabase, disconnectDatabase } from './config/database';
import { disconnectRedis } from './config/redis';
import { trackingGateway } from './modules/tracking/tracking.gateway';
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
    
    // Initialize WebSocket gateway
    trackingGateway.initialize(httpServer);
    
    // Start listening
    httpServer.listen(env.PORT, () => {
      logger.info(`✅ API server running on port ${env.PORT}`);
      logger.info(`Environment: ${env.NODE_ENV}`);
      logger.info(`Health check: http://localhost:${env.PORT}/health/ready`);
    });
    
    // Graceful shutdown
    const shutdown = async () => {
      logger.info('Shutting down server...');
      
      // Closes the sockets and the HTTP server they are attached to
      await trackingGateway.close();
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
