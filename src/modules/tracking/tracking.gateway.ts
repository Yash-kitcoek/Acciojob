import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env';
import { JWTPayload } from '../../shared/types';
import { Order } from '../orders/order.model';
import { logger } from '../../shared/logger';

export interface AuthenticatedSocket extends Socket {
  user?: JWTPayload;
}

export class TrackingGateway {
  private io: Server | null = null;
  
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
   * Broadcast rider location update to all clients tracking the order
   */
  broadcastLocationUpdate(orderId: string, data: any): void {
    if (!this.io) return;
    
    const roomName = `order:${orderId}`;
    this.io.to(roomName).emit('rider.location.updated', data);
    
    logger.debug('Location update broadcasted', { orderId, roomName });
  }
  
  broadcastOrderUpdate(orderId: string, data: any): void {
    if (!this.io) return;
    
    const roomName = `order:${orderId}`;
    this.io.to(roomName).emit('order.status.updated', data);
    
    logger.debug('Order update broadcasted', { orderId, roomName });
  }
  
  getIO(): Server | null {
    return this.io;
  }
}

export const trackingGateway = new TrackingGateway();
