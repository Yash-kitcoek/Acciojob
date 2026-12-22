import express, { Application } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env } from './config/env';
import { errorHandler } from './middleware/error-handler';
import { apiLimiter } from './middleware/rate-limit';

// Routes
import healthRoutes from './modules/health/health.routes';
import orderRoutes from './modules/orders/order.routes';
import riderRoutes from './modules/riders/rider.routes';
import trackingRoutes from './modules/tracking/tracking.routes';

export function createApp(): Application {
  const app = express();
  
  // Security middleware
  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN,
      credentials: true,
    })
  );
  
  // Body parsing
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));
  
  // Rate limiting
  app.use('/api', apiLimiter);
  
  // Routes
  app.use('/health', healthRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/riders', riderRoutes);
  app.use('/api/tracking', trackingRoutes);
  
  // 404 handler
  app.use((_req, res) => {
    res.status(404).json({
      error: {
        message: 'Route not found',
        code: 'NOT_FOUND',
      },
    });
  });
  
  // Error handler (must be last)
  app.use(errorHandler);
  
  return app;
}
