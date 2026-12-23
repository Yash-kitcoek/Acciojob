import { DispatchStatus, OfferStatus, OrderStatus } from '../../shared/types';
import { Offer } from '../dispatch/offer.model';
import { auditService } from '../dispatch/audit.service';
import { orderService } from '../orders/order.service';
import { trackingService } from '../tracking/tracking.service';
import { classifyDelay } from './delay';

export type ToolName =
  | 'get_order_details'
  | 'get_order_tracking'
  | 'get_dispatch_status'
  | 'classify_delay_reason';

export interface SupportTool {
  name: ToolName;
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
  
  /** Distances and ages instead of coordinates, which the AI provider has no need to see. */
  const getOrderTracking = async () => {
    const [order, { rider, eta_minutes }] = await Promise.all([
      orderService.getOrder(orderId),
      trackingService.getSnapshot(orderId),
    ]);
    const nextStop = order.status === OrderStatus.READY ? order.restaurantLocation : order.deliveryLocation;
    return {
      rider_assigned: Boolean(rider),
      location_is_stale: rider?.is_stale ?? null,
      location_age_minutes: rider && Math.round((Date.now() - rider.recorded_at.getTime()) / 60000),
      distance_km:
        rider && Number(trackingService.distanceKm([rider.lng, rider.lat], nextStop.coordinates).toFixed(1)),
      eta_minutes,
    };
  };
  
  const getDispatchStatus = async () => {
    const [order, expiredOffers, decisions] = await Promise.all([
      orderService.getOrder(orderId),
      Offer.countDocuments({ orderId, status: OfferStatus.EXPIRED }),
      auditService.getDecisions(orderId),
    ]);
    const lastSearch = decisions.filter(({ radiusMeters }) => radiusMeters).at(-1);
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
      trackingService.getSnapshot(orderId),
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
  
  const readAll = async () => {
    const [details, tracking, dispatch, delay] = await Promise.all([
      getOrderDetails(),
      getOrderTracking(),
      getDispatchStatus(),
      classifyDelayReason(),
    ]);
    return { details, tracking, dispatch, delay };
  };
  
  return { getOrderDetails, getOrderTracking, getDispatchStatus, classifyDelayReason, readAll };
}

type Tools = ReturnType<typeof createSupportTools>;
export type SupportFacts = Awaited<ReturnType<Tools['readAll']>>;

/** The tools as the AI sees them. onCall hears about each one after it succeeded. */
export function describeTools(tools: Tools, onCall: (name: ToolName) => void): SupportTool[] {
  const described: SupportTool[] = [
    {
      name: 'get_order_details',
      description: 'Status, payment, items and recorded times of the customer\'s order.',
      run: tools.getOrderDetails,
    },
    {
      name: 'get_order_tracking',
      description:
        'How far the assigned rider is from the next stop, and the estimated arrival. When location_is_stale is true the position is old and there is no current estimate.',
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
  return described.map((tool) => ({
    ...tool,
    run: async () => {
      const result = await tool.run();
      onCall(tool.name);
      return result;
    },
  }));
}
