import { env } from '../../config/env';
import { Assignment } from '../dispatch/assignment.model';
import { DispatchAttempt } from '../dispatch/dispatch-attempt.model';
import { Offer } from '../dispatch/offer.model';
import { dispatchQueue } from '../dispatch/queue';
import { Order } from '../orders/order.model';
import { onlineCutoff, Rider } from '../riders/rider.model';
import { DispatchStatus } from '../../shared/types';

const CACHE_MS = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Counts and timings for the last 24 hours. Contains no ids, names or positions. */
async function readMetrics() {
  const recent = { createdAt: { $gt: new Date(Date.now() - DAY_MS) } };
  const online = { isOnline: true, lastPingAt: { $gt: onlineCutoff() } };
  const countBy = async (model: typeof Order | typeof Offer) => {
    const groups = await (model as typeof Order).aggregate<{ _id: string; count: number }>([
      { $match: recent },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);
    return Object.fromEntries(groups.map(({ _id, count }) => [_id, count]));
  };
  
  const [orders, offers, ridersOnline, ridersFull, noRider, conflicts, waits, capacity, doubles, backlog] =
    await Promise.all([
      countBy(Order),
      countBy(Offer),
      Rider.countDocuments(online),
      Rider.countDocuments({ ...online, availableCapacityUnits: 0 }),
      Order.countDocuments({ ...recent, dispatchStatus: DispatchStatus.NO_RIDER_AVAILABLE }),
      DispatchAttempt.countDocuments({ 'candidates.reason': 'RESERVATION_CONFLICT' }),
      DispatchAttempt.find({ waitedMs: { $exists: true } })
        .sort({ createdAt: -1 })
        .limit(1000)
        .select('waitedMs')
        .lean(),
      Rider.countDocuments({
        $or: [
          { availableCapacityUnits: { $lt: 0 } },
          { $expr: { $gt: ['$availableCapacityUnits', '$totalCapacityUnits'] } },
        ],
      }),
      Assignment.aggregate<{ count: number }>([
        { $group: { _id: '$orderId', count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $count: 'count' },
      ]),
      queueBacklog(),
    ]);
  
  const sorted = waits.map(({ waitedMs }) => waitedMs!).sort((a, b) => a - b);
  return {
    generated_at: new Date(),
    window_hours: 24,
    orders,
    offers,
    riders: { online: ridersOnline, at_capacity: ridersFull },
    queue_backlog: backlog,
    orders_without_rider: noRider,
    ready_to_offer_ms: {
      samples: sorted.length,
      average: sorted.length ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length) : null,
      p95: sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : null,
    },
    reservation_conflicts: conflicts,
    double_assignments: doubles[0]?.count ?? 0,
    capacity_violations: capacity,
    offer_seconds: env.OFFER_TTL_SECONDS,
  };
}

/** null when Redis does not answer in time, because its commands wait for a lost connection. */
async function queueBacklog(): Promise<number | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1000); });
  const count = dispatchQueue.getJobCountByTypes('waiting', 'active', 'delayed').catch(() => null);
  return Promise.race([count, timeout]).finally(() => clearTimeout(timer));
}

let cached: { at: number; metrics: ReturnType<typeof readMetrics> } | null = null;

/** Shared for a few seconds, so many viewers cost one read. */
export function getMetrics(): ReturnType<typeof readMetrics> {
  if (!cached || Date.now() - cached.at > CACHE_MS) {
    const metrics = readMetrics();
    metrics.catch(() => { cached = null; });
    cached = { at: Date.now(), metrics };
  }
  return cached.metrics;
}
