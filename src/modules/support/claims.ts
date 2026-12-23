import { OrderStatus } from '../../shared/types';

export interface Facts {
  status: OrderStatus;
  hasRider: boolean;
  minutes: number[]; // every number of minutes the tools returned
}

const said = (what: string) => new RegExp(`(?<!(?:not|never|n't)\\s+)\\b(has|have|was|is|been)\\s+(already\\s+|been\\s+)*${what}\\b`, 'i');

/**
 * Finds a statement in an AI reply that the recorded data does not support, or null. It is
 * deliberately strict: a wrongly refused reply only means the customer gets the fixed sentences.
 */
export function findUnsupportedClaim(reply: string, { status, hasRider, minutes }: Facts): string | null {
  for (const [, first, second] of reply.matchAll(/(\d+)(?:\s*(?:-|–|to)\s*(\d+))?\s*(?:min\b|mins\b|minute)/gi)) {
    if ([first, second].some((n) => n && !minutes.includes(Number(n)))) return 'time';
  }
  if (/\b\d+\s*(hours?|hrs?|seconds?)\b/i.test(reply)) return 'time';
  // No tool returns any of these, so the model can only have made them up or be repeating the question
  if (/\b(traffic|weather|rain|storm|accident|breakdown|puncture|strike)\b/i.test(reply)) return 'cause';
  if (said('delivered').test(reply) && status !== OrderStatus.DELIVERED) return 'delivered';
  if (said('cancell?ed').test(reply) && status !== OrderStatus.CANCELLED) return 'cancelled';
  if (
    said('picked up').test(reply) &&
    ![OrderStatus.PICKED_UP, OrderStatus.DELIVERED].includes(status)
  ) {
    return 'picked up';
  }
  if (!hasRider && /\b(your|the|a) rider (is|has)\b(?! not (yet )?(been )?(assigned|found))/i.test(reply)) return 'rider';
  return null;
}
