import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env';
import { redis } from '../../config/redis';
import { JWTPayload, OrderStatus } from '../../shared/types';
import { Order } from '../orders/order.model';
import { logger } from '../../shared/logger';

const TRACKING_CHANNEL = 'tracking-events';

export interface AuthenticatedSocket extends Socket {
  user?: JWTPayload;
}

export class TrackingGateway {
  private io: Server | null = null;
  private subscriber: typeof redis | null = null;
  
  initialize(httpServer: HttpServer): void {
    this.io = new Server(httpServer, {
      cors: {
        origin: env.CORS_ORIGIN,
        credentials: true,
      },
      path: '/socket.io/',
    });
    
    // Authentication middleware
    this.io.use(async (socket: AuthenticatedSocket, next) => {
      try {
        const token = socket.handshake.auth.token || socket.handshake.headers.authorization?.split(' ')[1];
        
        if (!token) {
          return next(new Error('Authentication token required'));
        }
        
        const decoded = jwt.verify(token, env.JWT_SECRET, {
          issuer: env.JWT_ISSUER,
          audience: env.JWT_AUDIENCE,
        }) as JWTPayload;
        
        socket.user = decoded;
        next();
      } catch (error) {
        next(new Error('Invalid authentication token'));
      }
    });
    
    this.io.on('connection', (socket: AuthenticatedSocket) => {
      logger.info('Client connected', { socketId: socket.id, userId: socket.user?.userId });
      
      socket.on('track-order', async (orderId: string) => {
        await this.handleTrackOrder(socket, orderId);
      });
      
      socket.on('disconnect', () => {
        logger.info('Client disconnected', { socketId: socket.id });
      });
    });
    
    // Every API process forwards events to its own sockets, whichever process published them
    this.subscriber = redis.duplicate();
    this.subscriber.on('error', (error) => logger.error('Tracking subscriber error:', error));
    this.subscriber.on('message', (_channel, message) => {
      const { orderId, event, data } = JSON.parse(message);
      this.io?.to(`order:${orderId}`).emit(event, data);
    });
    this.subscriber.subscribe(TRACKING_CHANNEL).catch((error) => {
      logger.error('Failed to subscribe to tracking events:', error);
    });
    
    logger.info('✅ WebSocket tracking gateway initialized');
  }
  
  private async handleTrackOrder(socket: AuthenticatedSocket, orderId: string): Promise<void> {
    try {
      // Authorization: verify customer owns the order
      const order = await Order.findById(orderId);
      
      if (!order) {
        socket.emit('error', { message: 'Order not found' });
        return;
      }
      
      if (socket.user!.role === 'customer' && order.customerId !== socket.user!.userId) {
        socket.emit('error', { message: 'You can only track your own orders' });
        return;
      }
      
      // Join order-specific room
      const roomName = `order:${orderId}`;
      await socket.join(roomName);
      
      socket.emit('tracking-started', { orderId });
      
      logger.debug('Client tracking order', {
        socketId: socket.id,
        orderId,
        customerId: socket.user!.userId,
      });
    } catch (error: any) {
      logger.error('Track order error:', error);
      socket.emit('error', { message: 'Failed to start tracking' });
    }
  }
  
  /**
   * Publish through Redis because the worker, a separate process, has no sockets of its own.
   * Never throws: a failed notification must not undo a committed change.
   */
  private publish(orderId: string, event: string, data: object): void {
    redis.publish(TRACKING_CHANNEL, JSON.stringify({ orderId, event, data })).catch((error) => {
      logger.error('Failed to publish tracking event', { orderId, event, error: error.message });
    });
  }
  
  broadcastLocationUpdate(orderId: string, data: object): void {
    this.publish(orderId, 'rider.location.updated', data);
  }
  
  broadcastOrderUpdate(orderId: string, status: OrderStatus): void {
    this.publish(orderId, 'order.status.updated', { orderId, status });
  }
  
  async close(): Promise<void> {
    await this.subscriber?.quit();
    await this.io?.close();
  }
}

export const trackingGateway = new TrackingGateway();
