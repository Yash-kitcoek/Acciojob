import { DispatchStatus, OrderStatus, PaymentStatus } from '../../shared/types';
import { DelayReason } from './delay';
import { SupportFacts } from './support.tools';

/**
 * Everything an answer can say. The AI decides which of these a question needs; the server
 * writes the sentences from recorded data. So the AI cannot state a wrong status, time, place or
 * cause: it never writes one.
 */
export const FACTS = [
  'STATUS',
  'RIDER',
  'ARRIVAL',
  'DELAY',
  'DISPATCH',
  'PAYMENT',
  'ITEMS',
  'OUT_OF_SCOPE',
] as const;
export type Fact = (typeof FACTS)[number];

const STATUS_TEXT: Record<OrderStatus, string> = {
  PLACED: 'Your order is placed and waiting for payment.',
  ACCEPTED: 'The restaurant has your order and is preparing it.',
  READY: 'Your food is ready and we are looking for a rider.',
  PICKED_UP: 'Your order has been picked up and is on its way.',
  DELIVERED: 'Your order has been delivered.',
  CANCELLED: 'Your order was cancelled.',
};

const DELAY_TEXT: Partial<Record<DelayReason, string | null>> = {
  RESTAURANT_PREPARATION_DELAY: 'It is late because the restaurant is taking longer than usual to prepare it.',
  RIDER_SEARCH_DELAY: 'It is late because no rider nearby is free to take it yet.',
  RIDER_OFFER_EXPIRED: 'It is late because a rider did not accept it in time, so we are asking the next one.',
  AWAITING_PAYMENT: 'It will not start until the payment succeeds.',
  ORDER_CLOSED: null, // the status says it all
};

const isClosed = (status: OrderStatus) => [OrderStatus.DELIVERED, OrderStatus.CANCELLED].includes(status);

const WRITE: Record<Fact, (facts: SupportFacts) => string | null> = {
  STATUS: ({ details, tracking }) =>
    tracking.rider_assigned && details.status === OrderStatus.READY
      ? 'A rider has accepted your order and is going to the restaurant.'
      : STATUS_TEXT[details.status],
  
  RIDER: ({ details, tracking }) => {
    if (!tracking.rider_assigned) return details.status === OrderStatus.READY ? 'No rider is assigned yet.' : null;
    if (tracking.location_is_stale) {
      return `We do not have a current rider location; the last update was ${tracking.location_age_minutes} minute${tracking.location_age_minutes === 1 ? '' : 's'} ago.`;
    }
    const target = details.status === OrderStatus.READY ? 'the restaurant' : 'your address';
    return `The rider is about ${tracking.distance_km} km from ${target}.`;
  },
  
  ARRIVAL: ({ details, tracking }) => {
    if (tracking.eta_minutes) {
      return `Estimated arrival is about ${tracking.eta_minutes} minutes. This is approximate.`;
    }
    return isClosed(details.status) ? null : 'There is no arrival estimate right now.';
  },
  
  DELAY: ({ delay }) => {
    const text = DELAY_TEXT[delay.reason];
    return text === undefined ? 'We have no recorded cause for a delay.' : text;
  },
  
  DISPATCH: ({ details, dispatch }) => {
    if (dispatch.rider_assigned) return 'A rider has accepted the order.';
    if (details.status !== OrderStatus.READY) return null;
    const missed = dispatch.expired_offers;
    const now =
      dispatch.dispatch_status === DispatchStatus.OFFER_PENDING
        ? 'We have asked a rider and are waiting for the answer.'
        : 'We are searching for a free rider nearby.';
    return missed > 0 ? `${missed} rider${missed > 1 ? 's' : ''} did not answer in time. ${now}` : now;
  },
  
  PAYMENT: ({ details }) =>
    details.payment_status === PaymentStatus.PAID
      ? `Your payment of ₹${details.total_rupees} was received.`
      : `No payment is recorded yet. The total is ₹${details.total_rupees}.`,
  
  ITEMS: ({ details }) =>
    details.items.length > 0
      ? `You ordered ${details.items.map(({ name, quantity }) => `${quantity} × ${name}`).join(', ')}.`
      : null,
  
  OUT_OF_SCOPE: () => 'I can only help with questions about this order.',
};

/** Writes the chosen facts in a fixed order. */
export function writeAnswer(chosen: Iterable<Fact>, facts: SupportFacts): string {
  const wanted = new Set(chosen);
  const sentences = FACTS.filter((fact) => wanted.has(fact)).map((fact) => WRITE[fact](facts));
  return sentences.filter(Boolean).join(' ') || STATUS_TEXT[facts.details.status];
}
