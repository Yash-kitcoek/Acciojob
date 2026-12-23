import { IOutboxEvent, OutboxEvent } from './outbox.model';
import { abandonedBefore, dispatchJobId, dispatchQueue, gaveUpBefore } from '../modules/dispatch/queue';
import { offerService } from '../modules/dispatch/offer.service';
import { Order } from '../modules/orders/order.model';
import { DispatchStatus, OrderStatus, OutboxEventStatus } from '../shared/types';
import { logger } from '../shared/logger';
import { connectDatabase, disconnectDatabase } from '../config/database';
import { disconnectRedis } from '../config/redis';

export class OutboxPublisher {
  private running = false;
  private busy = new Set<string>();
  private intervalHandle: NodeJS.Timeout | null = null;
  private readonly POLL_INTERVAL_MS = 1000;
  private readonly RECOVERY_INTERVAL_MS = 60000;
  private readonly STOPPED_INTERVAL_MS = 10 * 60000;
  private lastRecoveryAt = 0;
  private readonly BATCH_SIZE = 50;
  
  async start(): Promise<void> {
    if (this.running) {
      logger.warn('Outbox publisher already running');
      return;
    }
    
    this.running = true;
    this.tick();
    this.intervalHandle = setInterval(() => this.tick(), this.POLL_INTERVAL_MS);
    logger.info('✅ Outbox publisher started');
  }
  
  async stop(): Promise<void> {
    this.running = false;
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
    logger.info('Outbox publisher stopped');
  }
  
  /**
   * Expiring needs only the database, so it goes on while Redis is down. Publishing waits for
   * Redis to return; the guard keeps later ticks from piling up behind it.
   */
  private async tick(): Promise<void> {
    await this.unlessBusy('expire', () => offerService.expireOverdueOffers());
    await this.unlessBusy('publish', () => this.publishPending());
  }
  
  private async unlessBusy(name: string, task: () => Promise<unknown>): Promise<void> {
    if (!this.running || this.busy.has(name)) return;
    this.busy.add(name);
    try {
      await task();
    } catch (error) {
      logger.error(`Outbox publisher failed to ${name}:`, error);
    } finally {
      this.busy.delete(name);
    }
  }
  
  private async publishPending(): Promise<void> {
    const pendingEvents = await OutboxEvent.find({ status: OutboxEventStatus.PENDING })
      .sort({ createdAt: 1 })
      .limit(this.BATCH_SIZE);
    for (const event of pendingEvents) await this.publishEvent(event);
    
    if (Date.now() - this.lastRecoveryAt > this.RECOVERY_INTERVAL_MS) {
      this.lastRecoveryAt = Date.now();
      await this.requeueLostOrders();
    }
  }
  
  /**
   * Redis can lose jobs that were already marked published. Orders still waiting after a
   * minute are queued again; the stable jobId makes this a no-op if the job still exists.
   * Orders whose search has stopped get one more search every 10 minutes, in case a wake-up was lost.
   */
  async requeueLostOrders(olderThanMs = this.RECOVERY_INTERVAL_MS): Promise<void> {
    const waiting = await Order.find({
      status: OrderStatus.READY,
      assignedRiderId: null,
      dispatchStatus: { $ne: DispatchStatus.OFFER_PENDING },
      // A search that finds nobody updates the order, so updatedAt is the time of the last one
      $or: [
        { readyAt: { $gt: gaveUpBefore() }, updatedAt: { $lt: new Date(Date.now() - olderThanMs) } },
        {
          readyAt: { $gt: abandonedBefore(), $lte: gaveUpBefore() },
          updatedAt: { $lt: new Date(Date.now() - this.STOPPED_INTERVAL_MS) },
        },
      ],
    })
      .select('_id')
      .limit(500);
    
    await dispatchQueue.addBulk(
      waiting.map((order) => ({
        name: 'dispatch-order',
        data: { orderId: order.id, eventId: 'recovery' },
        opts: { jobId: dispatchJobId(order.id) },
      }))
    );
  }
  
  private async publishEvent(event: IOutboxEvent): Promise<void> {
    try {
      // Every event type means the same thing: this order needs a rider
      await dispatchQueue.add(
        'dispatch-order',
        { orderId: event.aggregateId, eventId: event.id },
        { jobId: dispatchJobId(event.aggregateId) }
      );
      
      event.status = OutboxEventStatus.PUBLISHED;
      event.publishedAt = new Date();
      await event.save();
      
      logger.debug('Outbox event published', { eventId: event._id, orderId: event.aggregateId });
    } catch (error) {
      const { message } = error as Error;
      logger.error('Failed to publish outbox event', { eventId: event.id, error: message });
      
      event.attempts += 1;
      
      if (event.attempts >= 10) {
        event.status = OutboxEventStatus.FAILED;
        event.failedAt = new Date();
        event.error = message;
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
