import { DispatchStatus, OfferStatus } from '../../shared/types';
import { Offer } from '../dispatch/offer.model';
import { auditService } from '../dispatch/audit.service';
import { orderService } from '../orders/order.service';
import { trackingService } from '../tracking/tracking.service';
import { classifyDelay } from './delay';

export interface SupportTool {
  name: string;
  description: string;
  run: () => Promise<object>;
}

/**
 * Read-only tools for one order the caller may already see. They take no arguments, so
 * nothing written in the question can point them at another order.
 */
export function createSupportTools(orderId: string) {
  const getOrderDetails = async () => {
    const order = await orderService.getOrder(orderId);
    return {
      status: order.status,
      payment_status: order.paymentStatus,
      total_rupees: order.total / 100,
      items: order.items.map(({ name, quantity }) => ({ name, quantity })),
      placed_at: order.createdAt,
      accepted_at: order.acceptedAt ?? null,
      ready_at: order.readyAt ?? null,
    };
  };
  
  const getOrderTracking = () => trackingService.getSnapshot(orderId);
  
  const getDispatchStatus = async () => {
    const [order, expiredOffers, decisions] = await Promise.all([
      orderService.getOrder(orderId),
      Offer.countDocuments({ orderId, status: OfferStatus.EXPIRED }),
      auditService.getDecisions(orderId),
    ]);
    const lastSearch = decisions.filter(({ outcome }) => outcome !== 'OFFER_EXPIRED').at(-1);
    const skipped: Record<string, number> = {};
    for (const { decision, reason } of lastSearch?.candidates ?? []) {
      if (decision === 'SKIPPED') skipped[reason] = (skipped[reason] ?? 0) + 1;
    }
    return {
      dispatch_status: order.dispatchStatus as DispatchStatus,
      rider_assigned: Boolean(order.assignedRiderId),
      expired_offers: expiredOffers,
      nearby_riders_skipped: skipped,
    };
  };
  
  const classifyDelayReason = async () => {
    const [order, tracking, dispatch] = await Promise.all([
      orderService.getOrder(orderId),
      getOrderTracking(),
      getDispatchStatus(),
    ]);
    return classifyDelay({
      status: order.status,
      dispatchStatus: dispatch.dispatch_status,
      acceptedAt: order.acceptedAt,
      readyAt: order.readyAt,
      expiredOffers: dispatch.expired_offers,
      skippedRiders: dispatch.nearby_riders_skipped,
      rider: tracking.rider,
    });
  };
  
  return { getOrderDetails, getOrderTracking, getDispatchStatus, classifyDelayReason };
}

export function describeTools(tools: ReturnType<typeof createSupportTools>): SupportTool[] {
  return [
    {
      name: 'get_order_details',
      description: 'Status, payment, items and recorded times of the customer\'s order.',
      run: tools.getOrderDetails,
    },
    {
      name: 'get_order_tracking',
      description:
        'Rider position and estimated arrival. rider is null when nobody is assigned. When is_stale is true the position is old and there is no current estimate.',
      run: tools.getOrderTracking,
    },
    {
      name: 'get_dispatch_status',
      description: 'Progress of finding a rider, including how many rider offers expired and why nearby riders were passed over.',
      run: tools.getDispatchStatus,
    },
    {
      name: 'classify_delay_reason',
      description:
        'The only source for why an order is late: a reason code with the recorded evidence. Call it for any question about lateness.',
      run: tools.classifyDelayReason,
    },
  ];
}
