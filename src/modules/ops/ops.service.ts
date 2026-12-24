import mongoose, { PipelineStage } from 'mongoose';
import { env } from '../../config/env';
import { redis } from '../../config/redis';
import { OutboxEvent } from '../../events/outbox.model';
import { percentile } from '../../shared/percentile';
import { AssignmentStatus, DispatchStatus, OfferStatus, OrderStatus, OutboxEventStatus } from '../../shared/types';
import { within } from '../../shared/within';
import { Assignment } from '../dispatch/assignment.model';
import { DispatchAttempt } from '../dispatch/dispatch-attempt.model';
import { Offer } from '../dispatch/offer.model';
import { dispatchQueue, gaveUpBefore, STALLED_COUNT_KEY } from '../dispatch/queue';
import { Order } from '../orders/order.model';
import { isFresh, onlineCutoff, Rider } from '../riders/rider.model';
import { classifyDelay, HELD_UP } from '../support/delay';

const CACHE_MS = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_CLASSIFIED = 2000; // the newest; keeps one read small however many orders there are
const OVERDUE_AFTER_MS = 5000; // expiry runs every second

/**
 * Compares every rider's free slots with what their open offers and unfinished orders reserve.
 * A slot that leaked, or was given back twice, shows up here even while the numbers look valid.
 * All three reads share one snapshot, so changes in progress never look like a mismatch.
 */
export async function readSlotLedger(): Promise<{
  reserved: number;
  mismatched_riders: number;
  reservations_without_rider: number;
}> {
  const perRider = (status: object): PipelineStage[] => [
    { $match: { status } },
    { $group: { _id: '$riderId', units: { $sum: '$reservedUnits' } } },
  ];
  return mongoose.connection.transaction(async (session) => {
    const reserved = new Map<string, number>();
    const active = { $in: [AssignmentStatus.ASSIGNED, AssignmentStatus.PICKED_UP] };
    const groups = [
      ...(await Offer.aggregate<{ _id: string; units: number }>(perRider({ $eq: OfferStatus.PENDING })).session(session)),
      ...(await Assignment.aggregate<{ _id: string; units: number }>(perRider(active)).session(session)),
    ];
    for (const { _id, units } of groups) reserved.set(_id, (reserved.get(_id) ?? 0) + units);
    
    // Riders with nothing reserved only matter if a slot is missing
    const riders = await Rider.find({
      $or: [
        { _id: { $in: [...reserved.keys()] } },
        { $expr: { $ne: ['$availableCapacityUnits', '$totalCapacityUnits'] } },
      ],
    })
      .select('availableCapacityUnits totalCapacityUnits')
      .session(session)
      .lean();
    return {
      reserved: [...reserved.values()].reduce((a, b) => a + b, 0),
      mismatched_riders: riders.filter(
        (r) => r.totalCapacityUnits - r.availableCapacityUnits !== (reserved.get(String(r._id)) ?? 0)
      ).length,
      // Every rider with a reservation was looked up, so what is left belongs to deleted riders
      reservations_without_rider: reserved.size - riders.filter((r) => reserved.has(String(r._id))).length,
    };
  }, { readConcern: { level: 'snapshot' } });
}

/**
 * Why the unfinished orders of the last 24 hours are late, as they are now. Uses the same classifier
 * as the support answers, and counts each order once.
 */
export async function readDelayReasons() {
  const orders = await Order.find({
    status: { $in: [OrderStatus.PLACED, OrderStatus.ACCEPTED, OrderStatus.READY, OrderStatus.PICKED_UP] },
    createdAt: { $gt: new Date(Date.now() - DAY_MS) },
  })
    .sort({ createdAt: -1 })
    .limit(MAX_CLASSIFIED)
    .select('status dispatchStatus acceptedAt readyAt assignedRiderId')
    .lean();
  const waiting = orders.filter((o) => o.status === OrderStatus.READY && !o.assignedRiderId);
  const [riders, expired] = await Promise.all([
    Rider.find({ _id: { $in: orders.flatMap((o) => o.assignedRiderId ?? []) } }).select('lastPingAt').lean(),
    Offer.aggregate<{ _id: string; count: number }>([
      { $match: { orderId: { $in: waiting.map((o) => String(o._id)) }, status: OfferStatus.EXPIRED } },
      { $group: { _id: '$orderId', count: { $sum: 1 } } },
    ]),
  ]);
  const riderById = new Map(riders.map((r) => [String(r._id), r]));
  const expiredByOrder = new Map(expired.map((e) => [e._id, e.count]));
  
  const counts = new Map(HELD_UP.map((reason) => [reason, 0]));
  for (const order of orders) {
    const rider = riderById.get(order.assignedRiderId ?? '');
    const { reason } = classifyDelay({
      status: order.status,
      dispatchStatus: order.dispatchStatus,
      acceptedAt: order.acceptedAt,
      readyAt: order.readyAt,
      expiredOffers: expiredByOrder.get(String(order._id)) ?? 0,
      rider: rider?.lastPingAt ? { recorded_at: rider.lastPingAt, is_stale: !isFresh(rider) } : null,
    });
    if (counts.has(reason)) counts.set(reason, counts.get(reason)! + 1);
  }
  return {
    unfinished_orders: orders.length,
    delay_reasons: [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
  };
}

/** Contains no ids, names or positions. */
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
  
  const [delays, orders, offers, conflicts, batched, waits] = await Promise.all([
    readDelayReasons(),
    countBy(Order),
    countBy(Offer),
    DispatchAttempt.countDocuments({ ...recent, 'candidates.reason': 'RESERVATION_CONFLICT' }),
    DispatchAttempt.countDocuments({ ...recent, 'candidates.reason': 'SAME_ROUTE' }),
    DispatchAttempt.find({ ...recent, waitedMs: { $exists: true } })
      .sort({ createdAt: -1 })
      .limit(1000)
      .select('waitedMs')
      .lean(),
  ]);
  const noRider = {
    status: OrderStatus.READY,
    assignedRiderId: null,
    dispatchStatus: DispatchStatus.NO_RIDER_AVAILABLE,
  };
  const searching = { ...noRider, readyAt: { $gt: gaveUpBefore() } };
  const [ridersOnline, ridersFull, waiting, stopped, oldestWaiting, backlog, overdue, stalled, outboxFailed, oldestEvent] =
    await Promise.all([
      Rider.countDocuments(online),
      Rider.countDocuments({ ...online, availableCapacityUnits: 0 }),
      Order.countDocuments(searching),
      Order.countDocuments({ ...noRider, readyAt: { $lte: gaveUpBefore() } }),
      Order.findOne(searching).sort({ readyAt: 1 }).select('readyAt').lean(),
      // null when Redis does not answer
      within(1000, dispatchQueue.getJobCountByTypes('waiting', 'active', 'delayed'), null),
      Offer.countDocuments({
        status: OfferStatus.PENDING,
        expiresAt: { $lt: new Date(Date.now() - OVERDUE_AFTER_MS) },
      }),
      within(1000, redis.get(STALLED_COUNT_KEY).then(Number), null),
      OutboxEvent.countDocuments({ status: OutboxEventStatus.FAILED }),
      OutboxEvent.findOne({ status: OutboxEventStatus.PENDING }).sort({ createdAt: 1 }).lean(),
    ]);
  const [ledger, overCapacity, doubles] = await Promise.all([
    readSlotLedger(),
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
  ]);
  
  const ms = waits.map(({ waitedMs }) => waitedMs!);
  return {
    generated_at: new Date(),
    last_24_hours: {
      orders,
      offers,
      reservation_conflicts: conflicts,
      batched_offers: batched,
      ...delays,
      ready_to_offer_ms: {
        samples: ms.length, // the latest 1000 at most
        average: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null,
        p50: percentile(ms, 50),
        p95: percentile(ms, 95),
      },
    },
    now: {
      riders_online: ridersOnline,
      riders_at_capacity: ridersFull,
      orders_searching: waiting,
      orders_search_stopped: stopped,
      oldest_waiting_ms: oldestWaiting ? Date.now() - oldestWaiting.readyAt!.getTime() : 0,
      queue_backlog: backlog,
      offers_overdue: overdue,
      outbox_oldest_pending_ms: oldestEvent ? Date.now() - oldestEvent.createdAt.getTime() : 0,
      slots_reserved: ledger.reserved,
    },
    all_time: {
      double_assignments: doubles[0]?.count ?? 0,
      capacity_violations: overCapacity,
      slot_mismatches: ledger.mismatched_riders,
      reservations_without_rider: ledger.reservations_without_rider,
      outbox_failed: outboxFailed,
      stalled_jobs: stalled, // since Redis last lost its data
    },
    offer_seconds: env.OFFER_TTL_SECONDS,
  };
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
