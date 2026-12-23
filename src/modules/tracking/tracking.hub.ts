import { Response } from 'express';
import { redis } from '../../config/redis';
import { logger } from '../../shared/logger';
import { within } from '../../shared/within';
import { OfferStatus } from '../../shared/types';
import { Offer } from '../dispatch/offer.model';
import { TrackingSnapshot, trackingService } from './tracking.service';

const CHANNEL = 'changed';

/** What a stream is about: one order, or one rider's open offers. */
type Topic = `order:${string}` | `rider:${string}`;

interface Stream {
  clients: Set<Response>;
  queue: Promise<void>; // one snapshot at a time, so an older one is never sent last
  waiting?: boolean; // a snapshot for everyone has not been read yet, so it will be new enough
  last?: { snapshot: TrackingSnapshot; at: number };
}

const JITTER_METERS = 10;
const MAX_QUIET_MS = 10000;
const MAX_UNSENT_BYTES = 64 * 1024;
const MAX_TIMER_MS = 2 ** 31 - 1;

/** A few metres of GPS noise with nothing else new is not worth sending, unless it has been quiet. */
function isJitter({ snapshot: old, at }: NonNullable<Stream['last']>, next: TrackingSnapshot): boolean {
  if (!old.rider || !next.rider || Date.now() - at > MAX_QUIET_MS) return false;
  return (
    old.status === next.status &&
    old.dispatch_status === next.dispatch_status &&
    old.eta_minutes === next.eta_minutes &&
    old.rider.is_stale === next.rider.is_stale &&
    trackingService.distanceKm(
      [old.rider.lng, old.rider.lat],
      [next.rider.lng, next.rider.lat]
    ) * 1000 < JITTER_METERS
  );
}

async function readOffers(riderId: string) {
  const offers = await Offer.find({
    riderId,
    status: OfferStatus.PENDING,
    expiresAt: { $gt: new Date() },
  }).sort({ expiresAt: 1 });
  return {
    offers: offers.map((o) => ({ offer_id: o.id, order_id: o.orderId, expires_at: o.expiresAt })),
  };
}

/**
 * Server-Sent Events for order tracking and rider offers. Any process announces "this changed"
 * through Redis; each API process with someone watching reads the current state and sends it all.
 * Every event is a full snapshot, so a client that reconnects or misses one is never wrong.
 *
 * Announcements made while this process is cut off from Redis are lost, so everyone gets a new
 * snapshot when the connection returns.
 */
export class TrackingHub {
  heartbeatMs = 15000;
  private streams = new Map<Topic, Stream>();
  private subscriber: typeof redis | null = null;
  private subscribed: Promise<unknown> | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  
  orderChanged(orderId: string): void {
    this.notify(`order:${orderId}`);
  }
  
  offersChanged(riderId: string): void {
    this.notify(`rider:${riderId}`);
  }
  
  /** Never throws: a failed notification must not undo a committed change. */
  private notify(topic: Topic): void {
    redis.publish(CHANNEL, topic).catch((error) => {
      logger.error('Failed to publish change', { topic, error: error.message });
    });
  }
  
  /**
   * The caller must already have checked that this user may see the topic. The stream ends with
   * the token, given as its Unix time in seconds.
   */
  async addClient(topic: Topic, res: Response, tokenExpiresAt = Infinity): Promise<void> {
    // Listening before the first snapshot means no change is missed in between. Without Redis the
    // customer still gets the current state now, and changes once it is back.
    await within(1000, this.start(), null);
    if (res.destroyed) return; // left while waiting
    
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    
    const stream = this.streams.get(topic) ?? { clients: new Set(), queue: Promise.resolve() };
    this.streams.set(topic, stream);
    stream.clients.add(res);
    const expiry = setTimeout(() => res.end(), Math.min(tokenExpiresAt * 1000 - Date.now(), MAX_TIMER_MS));
    res.on('close', () => {
      clearTimeout(expiry);
      stream.clients.delete(res);
      if (stream.clients.size === 0) this.streams.delete(topic);
    });
    this.send(topic, [res]);
  }
  
  private send(topic: Topic, only?: Response[]): void {
    const stream = this.streams.get(topic);
    if (!stream || (!only && stream.waiting)) return;
    if (!only) stream.waiting = true;
    
    stream.queue = stream.queue.then(async () => {
      if (!only) stream.waiting = false;
      try {
        const id = topic.slice(topic.indexOf(':') + 1);
        let snapshot: object;
        if (topic.startsWith('order:')) {
          const tracking = await trackingService.getSnapshot(id);
          if (!only && stream.last && isJitter(stream.last, tracking)) return;
          // The oldest state anyone still has: a later viewer's snapshot must not hide a change from the others
          if (!only || !stream.last) stream.last = { snapshot: tracking, at: Date.now() };
          snapshot = tracking;
        } else {
          snapshot = await readOffers(id);
        }
        const message = `data: ${JSON.stringify(snapshot)}\n\n`;
        for (const client of only ?? stream.clients) this.write(client, message);
      } catch (error) {
        logger.error('Failed to send snapshot', { topic, error });
      }
    });
  }
  
  /** Drops a client that reads too slowly, so it cannot fill the memory. It will reconnect. */
  private write(client: Response, message: string): void {
    client.write(message);
    if (client.writableLength > MAX_UNSENT_BYTES) {
      logger.warn('Closing a tracking stream that reads too slowly');
      client.destroy();
    }
  }
  
  private start(): Promise<unknown> {
    if (!this.subscribed) {
      const subscriber = redis.duplicate();
      this.subscriber = subscriber;
      subscriber.on('error', (error) => logger.error('Tracking subscriber error:', error));
      subscriber.on('message', (_channel, topic) => this.send(topic as Topic));
      this.subscribed = new Promise<void>((resolve) => {
        // On every connection, the first and each one after an outage
        subscriber.on('ready', () => {
          subscriber.subscribe(CHANNEL).then(
            () => {
              for (const topic of this.streams.keys()) this.send(topic);
              resolve();
            },
            (error) => logger.error('Failed to subscribe to changes', { error: error.message })
          );
        });
      });
      // Comments keep proxies from closing a quiet connection
      this.heartbeat = setInterval(() => {
        for (const { clients } of this.streams.values()) {
          for (const client of clients) this.write(client, ': heartbeat\n\n');
        }
      }, this.heartbeatMs);
    }
    return this.subscribed;
  }
  
  clientCount(topic: Topic): number {
    return this.streams.get(topic)?.clients.size ?? 0;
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
