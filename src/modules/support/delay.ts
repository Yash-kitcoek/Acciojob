import { env } from '../../config/env';
import { DispatchStatus, OrderStatus } from '../../shared/types';

export type DelayReason =
  | 'AWAITING_PAYMENT'
  | 'RESTAURANT_PREPARATION_DELAY'
  | 'RIDER_SEARCH_DELAY'
  | 'RIDER_OFFER_EXPIRED'
  | 'WAITING_FOR_PICKUP'
  | 'RIDER_EN_ROUTE'
  | 'LOCATION_STALE'
  | 'NO_DELAY_OBSERVED'
  | 'ORDER_CLOSED'
  | 'UNKNOWN_OR_INSUFFICIENT_DATA';

/** The reasons that mean an order is held up. The others say it is on its way, on time or finished. */
export const HELD_UP: DelayReason[] = [
  'AWAITING_PAYMENT',
  'RESTAURANT_PREPARATION_DELAY',
  'RIDER_SEARCH_DELAY',
  'RIDER_OFFER_EXPIRED',
  'LOCATION_STALE',
  'UNKNOWN_OR_INSUFFICIENT_DATA',
];

export interface DelayFacts {
  status: OrderStatus;
  dispatchStatus: DispatchStatus;
  acceptedAt?: Date;
  readyAt?: Date;
  expiredOffers: number;
  skippedRiders?: Record<string, number>; // reasons from the latest search
  rider: { recorded_at: Date; is_stale: boolean } | null;
}

const minutesSince = (date: Date) => Math.floor((Date.now() - date.getTime()) / 60000);

export interface DelayClassification {
  reason: DelayReason;
  /** MEDIUM when it rests on a time threshold rather than a recorded event. */
  confidence: 'HIGH' | 'MEDIUM' | 'NONE';
  evidence: string[];
}

/** Explains a delay only from recorded facts. It never guesses causes such as traffic. */
export function classifyDelay(facts: DelayFacts): DelayClassification {
  const { reason, evidence } = findReason(facts);
  const confidence =
    reason === 'UNKNOWN_OR_INSUFFICIENT_DATA' ? 'NONE'
    : reason === 'RESTAURANT_PREPARATION_DELAY' ? 'MEDIUM'
    : 'HIGH';
  return { reason, confidence, evidence };
}

function findReason(facts: DelayFacts): { reason: DelayReason; evidence: string[] } {
  const { status, acceptedAt, readyAt, expiredOffers, rider } = facts;
  
  if (status === OrderStatus.DELIVERED || status === OrderStatus.CANCELLED) {
    return { reason: 'ORDER_CLOSED', evidence: [`Order is ${status}`] };
  }
  if (status === OrderStatus.PLACED) {
    return { reason: 'AWAITING_PAYMENT', evidence: ['No successful payment is recorded'] };
  }
  
  if (status === OrderStatus.ACCEPTED) {
    if (!acceptedAt) return { reason: 'UNKNOWN_OR_INSUFFICIENT_DATA', evidence: ['Acceptance time is missing'] };
    const minutes = minutesSince(acceptedAt);
    const evidence = [
      `Accepted ${minutes} minutes ago and not marked ready`,
      `Preparation threshold is ${env.PREPARATION_THRESHOLD_MINUTES} minutes`,
    ];
    const late = minutes >= env.PREPARATION_THRESHOLD_MINUTES;
    return { reason: late ? 'RESTAURANT_PREPARATION_DELAY' : 'NO_DELAY_OBSERVED', evidence };
  }
  
  if (rider) {
    const evidence = [`Last rider location is from ${rider.recorded_at.toISOString()}`];
    if (rider.is_stale) return { reason: 'LOCATION_STALE', evidence };
    return status === OrderStatus.PICKED_UP
      ? { reason: 'RIDER_EN_ROUTE', evidence: ['Order is picked up', ...evidence] }
      : { reason: 'WAITING_FOR_PICKUP', evidence: ['A rider accepted the order', ...evidence] };
  }
  
  if (status === OrderStatus.READY && readyAt) {
    const evidence = [`Ready for ${minutesSince(readyAt)} minutes without a rider`];
    const skipped = Object.entries(facts.skippedRiders ?? {});
    if (skipped.length > 0) {
      evidence.push(`Nearby riders passed over: ${skipped.map(([why, n]) => `${n} ${why}`).join(', ')}`);
    }
    if (expiredOffers > 0) {
      evidence.push(`${expiredOffers} rider offers expired`);
      return { reason: 'RIDER_OFFER_EXPIRED', evidence };
    }
    if (facts.dispatchStatus === DispatchStatus.NO_RIDER_AVAILABLE) {
      evidence.push('No eligible rider was found nearby');
      return { reason: 'RIDER_SEARCH_DELAY', evidence };
    }
    return { reason: 'NO_DELAY_OBSERVED', evidence };
  }
  return { reason: 'UNKNOWN_OR_INSUFFICIENT_DATA', evidence: ['No rider or timing data is recorded'] };
}
