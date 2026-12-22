import { Response } from 'express';
import { redis } from '../../config/redis';
import { logger } from '../../shared/logger';
import { trackingService } from './tracking.service';

const CHANNEL = 'order-changed';

interface Stream {
  clients: Set<Response>;
  queue: Promise<void>; // one snapshot at a time, so an older one is never sent last
}

/**
 * Server-Sent Events for order tracking. Any process announces "this order changed" through
 * Redis; each API process with someone watching reads the current state and sends all of it.
 * Every event is a full snapshot, so a client that reconnects or misses one is never wrong.
 */
export class TrackingHub {
  heartbeatMs = 15000;
  private streams = new Map<string, Stream>();
  private subscriber: typeof redis | null = null;
  private subscribed: Promise<unknown> | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  
  /** Never throws: a failed notification must not undo a committed change. */
  notify(orderId: string): void {
    redis.publish(CHANNEL, orderId).catch((error) => {
      logger.error('Failed to publish order change', { orderId, error: error.message });
    });
  }
  
  /** The caller must already have checked that this user may see the order. */
  async addClient(orderId: string, res: Response): Promise<void> {
    await this.start(); // before the first snapshot, so no change is missed in between
    
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    
    const stream = this.streams.get(orderId) ?? { clients: new Set(), queue: Promise.resolve() };
    this.streams.set(orderId, stream);
    stream.clients.add(res);
    res.on('close', () => {
      stream.clients.delete(res);
      if (stream.clients.size === 0) this.streams.delete(orderId);
    });
    this.send(orderId, [res]);
  }
  
  private send(orderId: string, only?: Response[]): void {
    const stream = this.streams.get(orderId);
    if (!stream) return;
    
    stream.queue = stream.queue.then(async () => {
      try {
        const snapshot = await trackingService.getSnapshot(orderId);
        const message = `data: ${JSON.stringify(snapshot)}\n\n`;
        for (const client of only ?? stream.clients) client.write(message);
      } catch (error) {
        logger.error('Failed to send tracking snapshot', { orderId, error });
      }
    });
  }
  
  private start(): Promise<unknown> {
    if (!this.subscribed) {
      this.subscriber = redis.duplicate();
      this.subscriber.on('error', (error) => logger.error('Tracking subscriber error:', error));
      this.subscriber.on('message', (_channel, orderId) => this.send(orderId));
      this.subscribed = this.subscriber.subscribe(CHANNEL);
      // Comments keep proxies from closing a quiet connection
      this.heartbeat = setInterval(() => {
        for (const { clients } of this.streams.values()) {
          for (const client of clients) client.write(': heartbeat\n\n');
        }
      }, this.heartbeatMs);
    }
    return this.subscribed;
  }
  
  clientCount(orderId: string): number {
    return this.streams.get(orderId)?.clients.size ?? 0;
  }
  
  async close(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const { clients } of this.streams.values()) {
      for (const client of clients) client.end();
    }
    await this.subscriber?.quit();
  }
}

export const trackingHub = new TrackingHub();
