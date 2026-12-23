import path from 'path';
import express, { Application } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env';
import { errorHandler } from './middleware/error-handler';
import { requestId } from './middleware/request-id';
import {
  apiLimiter,
  authFailureLimiter,
  demoLimiter,
  evaluationLimiter,
  webhookLimiter,
} from './middleware/rate-limit';

// Routes
import healthRoutes from './modules/health/health.routes';
import orderRoutes from './modules/orders/order.routes';
import riderRoutes from './modules/riders/rider.routes';
import paymentRoutes from './modules/payments/payment.routes';
import evaluationRoutes from './modules/evaluation/evaluation.routes';
import opsRoutes from './modules/ops/ops.routes';
import supportRoutes from './modules/support/support.routes';
import { openapi } from './docs/openapi';
import demoRoutes from './modules/demo/demo.routes';

export function createApp(): Application {
  const app = express();
  
  // One proxy (the hosting platform) sits in front, so req.ip is the real client
  app.set('trust proxy', 1);
  
  app.use(requestId);
  
  // Security middleware
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          'img-src': ["'self'", 'data:', 'https://tile.openstreetmap.org'],
        },
      },
      // OpenStreetMap requires a referrer on tile requests
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    })
  );
  app.use(
    cors({
      origin: env.CORS_ORIGIN,
      credentials: true,
    })
  );
  
  // Before express.json, because the signature covers the raw body, and before the rate
  // limiter, because every payment arrives from the provider's few addresses
  app.use('/api/payments', webhookLimiter, paymentRoutes);
  
  // Rate limiting
  app.use('/api', authFailureLimiter, apiLimiter);
  
  // Body parsing
  app.use(express.json({ limit: '1mb' }));
  
  // Routes
  app.use('/health', healthRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/riders', riderRoutes);
  app.use('/api/support', supportRoutes);
  app.use('/api/ops', opsRoutes);
  
  app.get('/openapi.json', (_req, res) => res.json(openapi));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));
  
  if (env.ENABLE_EVAL_ACTORS === 'true') {
    app.use('/api/eval', evaluationLimiter, evaluationRoutes);
  }
  
  if (env.DEMO_MODE === 'true') {
    app.use('/api/demo', demoLimiter, demoRoutes);
    app.use('/leaflet', express.static(path.join(__dirname, '../node_modules/leaflet/dist')));
    app.use(express.static(path.join(__dirname, '../public')));
  }
  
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
