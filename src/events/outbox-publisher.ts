import { OutboxEvent } from './outbox.model';
import { dispatchQueue } from '../modules/dispatch/queue';
import { Order } from '../modules/orders/order.model';
import { OrderStatus, OutboxEventStatus, EventType } from '../shared/types';
import { logger } from '../shared/logger';
import { connectDatabase, disconnectDatabase } from '../config/database';
import { disconnectRedis } from '../config/redis';

export class OutboxPublisher {
  private running = false;
  private intervalHandle: NodeJS.Timeout | null = null;
  private readonly POLL_INTERVAL_MS = 1000;
  private readonly RECOVERY_INTERVAL_MS = 60000;
  private lastRecoveryAt = 0;
  private readonly BATCH_SIZE = 50;
  
  async start(): Promise<void> {
    if (this.running) {
      logger.warn('Outbox publisher already running');
      return;
    }
    
    this.running = true;
    logger.info('✅ Outbox publisher started');
    
    // Immediate first run
    await this.poll();
    
    // Then poll periodically
    this.intervalHandle = setInterval(() => {
      this.poll().catch((error) => {
        logger.error('Outbox poll error:', error);
      });
    }, this.POLL_INTERVAL_MS);
  }
  
  async stop(): Promise<void> {
    this.running = false;
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
    logger.info('Outbox publisher stopped');
  }
  
  private async poll(): Promise<void> {
    if (!this.running) return;
    
    try {
      const pendingEvents = await OutboxEvent.find({
        status: OutboxEventStatus.PENDING,
      })
        .sort({ createdAt: 1 })
        .limit(this.BATCH_SIZE)
        .exec();
      
      if (pendingEvents.length > 0) {
        logger.debug(`Found ${pendingEvents.length} pending outbox events`);
      }
      
      for (const event of pendingEvents) {
        await this.publishEvent(event);
      }
      
      if (Date.now() - this.lastRecoveryAt > this.RECOVERY_INTERVAL_MS) {
        this.lastRecoveryAt = Date.now();
        await this.requeueLostOrders();
      }
    } catch (error) {
      logger.error('Error polling outbox:', error);
    }
  }
  
  /**
   * Redis can lose jobs that were already marked published. Orders still waiting after a
   * minute are queued again; the stable jobId makes this a no-op if the job still exists.
   */
  async requeueLostOrders(olderThanMs = this.RECOVERY_INTERVAL_MS): Promise<void> {
    const waiting = await Order.find({
      status: OrderStatus.READY,
      assignedRiderId: null,
      updatedAt: { $lt: new Date(Date.now() - olderThanMs) },
    })
      .select('_id')
      .limit(500);
    
    await dispatchQueue.addBulk(
      waiting.map((order) => ({
        name: 'dispatch-order',
        data: { orderId: order.id, eventId: 'recovery' },
        opts: { jobId: `dispatch-${order.id}` },
      }))
    );
  }
  
  private async publishEvent(event: any): Promise<void> {
    try {
      if (event.eventType === EventType.ORDER_READY) {
        // Use stable jobId to prevent duplicate queue entries
        const jobId = `dispatch-${event.aggregateId}`;
        
        await dispatchQueue.add(
          'dispatch-order',
          {
            orderId: event.payload.orderId,
            eventId: event._id.toString(),
          },
          { jobId }
        );
        
        // Mark as published
        event.status = OutboxEventStatus.PUBLISHED;
        event.publishedAt = new Date();
        await event.save();
        
        logger.debug('Outbox event published', {
          eventId: event._id,
          orderId: event.aggregateId,
        });
      }
    } catch (error: any) {
      logger.error('Failed to publish outbox event', {
        eventId: event._id,
        error: error.message,
      });
      
      event.attempts += 1;
      
      if (event.attempts >= 10) {
        event.status = OutboxEventStatus.FAILED;
        event.failedAt = new Date();
        event.error = error.message;
      }
      
      await event.save();
    }
  }
}

// Standalone process entry point
if (require.main === module) {
  const publisher = new OutboxPublisher();
  
  const main = async () => {
    try {
      await connectDatabase();
      await publisher.start();
      
      logger.info('Outbox publisher process running');
    } catch (error) {
      logger.error('Failed to start outbox publisher:', error);
      process.exit(1);
    }
  };
  
  const shutdown = async () => {
    logger.info('Shutting down outbox publisher...');
    await publisher.stop();
    await disconnectDatabase();
    await disconnectRedis();
    process.exit(0);
  };
  
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  
  main();
}

export const outboxPublisher = new OutboxPublisher();
