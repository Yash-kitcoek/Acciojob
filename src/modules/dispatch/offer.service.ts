import mongoose, { ClientSession } from 'mongoose';
import { env } from '../../config/env';
import { OutboxEvent } from '../../events/outbox.model';
import { ConflictError, isDuplicateKey, NotFoundError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { DispatchStatus, EventType, OfferStatus, OrderStatus } from '../../shared/types';
import { IOrder, Order } from '../orders/order.model';
import { IRider, onlineCutoff, Rider } from '../riders/rider.model';
import { riderService } from '../riders/rider.service';
import { trackingHub } from '../tracking/tracking.hub';
import { Assignment } from './assignment.model';
import { auditService } from './audit.service';
import { findRidersOnRoute } from './batching';
import { ICandidate } from './dispatch-attempt.model';
import { IOffer, Offer } from './offer.model';

export interface DispatchResult {
  offer?: IOffer;
  reason: string;
  retry?: boolean; // true when a later attempt could still find a rider
}

/** An order that still needs a rider. Every write that depends on this repeats the condition. */
const needsRider = { status: OrderStatus.READY, assignedRiderId: null };

/** Thrown inside a transaction to undo it when the order was taken or cancelled meanwhile. */
class OrderGone extends Error {}

type OpenOffer = Pick<IOffer, 'orderId' | 'riderId' | 'expiresAt'> & { _id: unknown };

const OPEN_OFFERS_MAX_AGE_MS = 500;

export class OfferService {
  private openOffers: Promise<OpenOffer[]> | null = null;
  private openOffersReadAt = 0;
  
  /**
   * Offers a ready order to the nearest eligible rider who has not had a turn yet.
   * With ENABLE_BATCHING, one slightly farther away who already collects an order for the same
   * route is asked first (batching.ts).
   * Safe to run any number of times at once: at most one live offer can exist per order.
   */
  async dispatchOrder(orderId: string, attemptNo = 1): Promise<DispatchResult> {
    const order = await Order.findOne({ _id: orderId, ...needsRider });
    if (!order) {
      return { reason: 'Order does not need a rider' };
    }
    if (await Offer.exists({ orderId, status: OfferStatus.PENDING })) {
      return { reason: 'Order already has a live offer' };
    }
    
    const waitedMs = Date.now() - (order.readyAt ?? order.updatedAt).getTime();
    const retry = waitedMs < env.DISPATCH_GIVE_UP_MINUTES * 60000;
    // Double the search radius on every attempt, up to the configured maximum. An order that gets
    // no further attempt uses the maximum at once.
    const radius = retry
      ? Math.min(env.DISPATCH_INITIAL_RADIUS_METERS * 2 ** (attemptNo - 1), env.DISPATCH_MAX_RADIUS_METERS)
      : env.DISPATCH_MAX_RADIUS_METERS;
    const alreadyOffered = await Offer.distinct('riderId', { orderId });
    const candidates = await riderService.findNearbyEligibleRiders(
      order.restaurantLocation.coordinates,
      order.capacityUnits,
      radius,
      alreadyOffered
    );
    const batching = env.ENABLE_BATCHING === 'true' && candidates.length > 1;
    const onRoute = batching ? await findRidersOnRoute(order, candidates) : new Set<string>();
    const tried: ICandidate[] = [];
    const record = () =>
      auditService.recordSearch({
        orderId,
        attemptNo,
        pickup: order.restaurantLocation.coordinates,
        requiredUnits: order.capacityUnits,
        radiusMeters: radius,
        alreadyOffered,
        tried,
        waitedMs: alreadyOffered.length === 0 && tried.at(-1)?.decision === 'OFFERED' ? waitedMs : undefined,
      });
    
    const batchFirst = [
      ...candidates.filter(({ id }) => onRoute.has(id)),
      ...candidates.filter(({ id }) => !onRoute.has(id)),
    ];
    for (const { id: riderId, distanceMeters } of batchFirst) {
      const result = await this.createOffer(order, riderId);
      if (!result) {
        tried.push({ riderId, distanceMeters, decision: 'SKIPPED', reason: 'RESERVATION_CONFLICT' });
        continue;
      }
      if (result.offer) {
        logger.info('Order offered', { orderId, riderId, offerId: result.offer.id });
        this.offersChanged(riderId);
        const reason = onRoute.has(riderId) ? 'SAME_ROUTE' : 'NEAREST_ELIGIBLE';
        tried.push({ riderId, distanceMeters, decision: 'OFFERED', reason });
        await record();
      }
      return result;
    }
    
    await Order.updateOne(
      { _id: orderId, ...needsRider, dispatchStatus: { $ne: DispatchStatus.OFFER_PENDING } },
      { dispatchStatus: DispatchStatus.NO_RIDER_AVAILABLE }
    );
    await record();
    return { reason: 'No eligible rider', retry };
  }
  
  /** Reserves a slot and creates the offer together. Returns null when this rider is not free. */
  private async createOffer(order: IOrder, riderId: string): Promise<DispatchResult | null> {
    try {
      return await mongoose.connection.transaction(async (session) => {
        // On a retry another worker has usually won already; leave without touching the rider
        const live = { orderId: order.id, status: OfferStatus.PENDING };
        if (await Offer.exists(live).session(session)) {
          return { reason: 'Order already has a live offer' };
        }
        
        // Checked again here because the rider may have changed since the search
        const reserved = await Rider.updateOne(
          {
            _id: riderId,
            isOnline: true,
            lastPingAt: { $gt: onlineCutoff() },
            availableCapacityUnits: { $gte: order.capacityUnits },
          },
          { $inc: { availableCapacityUnits: -order.capacityUnits } },
          { session }
        );
        if (reserved.matchedCount === 0) return null;
        
        const updated = await Order.updateOne(
          { _id: order._id, ...needsRider },
          { dispatchStatus: DispatchStatus.OFFER_PENDING },
          { session }
        );
        if (updated.matchedCount === 0) throw new OrderGone(); // gives the slot back
        
        const [offer] = await Offer.create(
          [
            {
              orderId: order.id,
              riderId,
              reservedUnits: order.capacityUnits,
              expiresAt: new Date(Date.now() + env.OFFER_TTL_SECONDS * 1000),
            },
          ],
          { session }
        );
        return { offer, reason: 'Offered' };
      });
    } catch (error) {
      if (error instanceof OrderGone) return { reason: 'Order no longer needs a rider' };
      if (isDuplicateKey(error)) return { reason: 'Order already has a live offer' };
      throw error;
    }
  }
  
  /**
   * The only way an order gets a rider. Accept, expiry, cancel and going offline all change the
   * same offer document from PENDING, so exactly one of them wins however close they run.
   * A rider who is switched off or silent for 60 seconds is refused, and the order moves on.
   */
  async acceptOffer(offerId: string, riderId: string): Promise<IOffer> {
    const { offer, lost } = await mongoose.connection.transaction(async (session) => {
      const now = new Date();
      const online = { _id: riderId, isOnline: true, lastPingAt: { $gt: onlineCutoff() } };
      if (!(await Rider.exists(online).session(session))) {
        const lost = await Offer.findOne({
          _id: offerId, riderId, status: OfferStatus.PENDING, expiresAt: { $gt: now },
        }).session(session);
        if (lost) {
          await this.passOn(offerId, lost.orderId, OfferStatus.CANCELLED, session);
          return { lost }; // an error thrown here would undo it
        }
      }
      
      const offer = await Offer.findOneAndUpdate(
        { _id: offerId, riderId, status: OfferStatus.PENDING, expiresAt: { $gt: now } },
        { status: OfferStatus.ACCEPTED, respondedAt: now },
        { session, returnDocument: 'after' }
      );
      if (!offer) {
        await this.explainRefusal(offerId, riderId, session);
      }
      
      const { orderId, reservedUnits } = offer!;
      const updated = await Order.updateOne(
        { _id: orderId, ...needsRider },
        { assignedRiderId: riderId, dispatchStatus: DispatchStatus.ASSIGNED },
        { session }
      );
      if (updated.matchedCount === 0) {
        throw new ConflictError('Order is no longer available', 'ORDER_UNAVAILABLE');
      }
      
      // The slot reserved by the offer now belongs to the assignment
      await Assignment.create([{ orderId, riderId, reservedUnits }], { session });
      return { offer: offer! };
    });
    
    this.offersChanged(riderId);
    if (lost) {
      await auditService.recordLostOffer(lost.orderId, riderId, 'RIDER_WENT_OFFLINE');
      throw new ConflictError('You are offline, so this offer goes to another rider', 'RIDER_OFFLINE');
    }
    logger.info('Offer accepted', { orderId: offer.orderId, riderId, offerId });
    trackingHub.orderChanged(offer.orderId);
    return offer;
  }
  
  private async explainRefusal(offerId: string, riderId: string, session: ClientSession) {
    const offer = await Offer.findOne({ _id: offerId, riderId }).session(session);
    if (!offer) {
      throw new NotFoundError('Offer');
    }
    if (offer.status === OfferStatus.PENDING || offer.status === OfferStatus.EXPIRED) {
      throw new ConflictError('Offer has expired', 'OFFER_EXPIRED');
    }
    throw new ConflictError(`Offer is already ${offer.status}`, 'OFFER_NOT_PENDING');
  }
  
  /** Expires overdue offers and queues each order for its next rider. */
  async expireOverdueOffers(): Promise<number> {
    const overdue = await Offer.find({
      status: OfferStatus.PENDING,
      expiresAt: { $lte: new Date() },
    })
      .sort({ expiresAt: 1 })
      .limit(200);
    
    const results = await Promise.allSettled(overdue.map((offer) => this.expireOffer(offer)));
    for (const result of results) {
      if (result.status === 'rejected') logger.error('Failed to expire offer', result.reason);
    }
    return overdue.length;
  }
  
  private async expireOffer({ id, orderId, riderId }: IOffer): Promise<void> {
    const expired = await mongoose.connection.transaction((session) =>
      this.passOn(id, orderId, OfferStatus.EXPIRED, session)
    );
    if (!expired) return;
    
    this.offersChanged(riderId);
    await auditService.recordLostOffer(orderId, riderId, 'OFFER_EXPIRED');
  }
  
  /**
   * Switches a rider off and passes their unanswered offers to the next rider at once. Both this
   * and dispatch write the rider, so an offer made at the same moment is either seen here or not made.
   */
  async takeRiderOffline(riderId: string): Promise<IRider> {
    const { rider, orderIds } = await mongoose.connection.transaction(async (session) => {
      const rider = await Rider.findByIdAndUpdate(
        riderId,
        { isOnline: false },
        { session, returnDocument: 'after' }
      );
      if (!rider) throw new NotFoundError('Rider');
      
      const orderIds: string[] = [];
      for (const { id, orderId } of await Offer.find({ riderId, status: OfferStatus.PENDING }).session(session)) {
        if (await this.passOn(id, orderId, OfferStatus.CANCELLED, session)) orderIds.push(orderId);
      }
      return { rider, orderIds };
    });
    
    logger.info('Rider went offline', { riderId, offersPassedOn: orderIds.length });
    if (orderIds.length === 0) return rider;
    this.offersChanged(riderId);
    await Promise.all(orderIds.map((id) => auditService.recordLostOffer(id, riderId, 'RIDER_WENT_OFFLINE')));
    return (await Rider.findById(riderId)) ?? rider; // with the freed slots
  }
  
  /** Ends an offer that got no answer and queues its order for the next rider. */
  private async passOn(
    offerId: string,
    orderId: string,
    status: OfferStatus.EXPIRED | OfferStatus.CANCELLED,
    session: ClientSession
  ): Promise<boolean> {
    if (!(await this.closePendingOffer({ _id: offerId }, status, session))) return false;
    
    const updated = await Order.updateOne(
      { _id: orderId, ...needsRider },
      { dispatchStatus: DispatchStatus.QUEUED },
      { session }
    );
    if (updated.matchedCount > 0) {
      const eventType =
        status === OfferStatus.EXPIRED ? EventType.OFFER_EXPIRED : EventType.RIDER_WENT_OFFLINE;
      await OutboxEvent.create([{ aggregateId: orderId, eventType, payload: { orderId } }], { session });
    }
    return true;
  }
  
  /**
   * Ends a live offer and gives its slot back. The PENDING condition makes that happen once.
   * Returns the offer that ended; call offersChanged for its rider after the commit.
   */
  async closePendingOffer(
    filter: { _id: string } | { orderId: string },
    status: OfferStatus.EXPIRED | OfferStatus.CANCELLED,
    session: ClientSession
  ): Promise<IOffer | null> {
    const offer = await Offer.findOneAndUpdate(
      { ...filter, status: OfferStatus.PENDING },
      { status, respondedAt: new Date() },
      { session }
    );
    if (!offer) return null;
    
    await Rider.updateOne(
      { _id: offer.riderId },
      { $inc: { availableCapacityUnits: offer.reservedUnits } },
      { session }
    );
    return offer;
  }
  
  /**
   * Every rider asks for offers again and again, so all of them share one read of the open
   * offers instead of making a query each. An offer can show up to half a second late; accepting
   * always checks the database.
   */
  async getOpenOffers(riderId: string): Promise<OpenOffer[]> {
    if (!this.openOffers || Date.now() - this.openOffersReadAt > OPEN_OFFERS_MAX_AGE_MS) {
      this.openOffersReadAt = Date.now();
      const read = Offer.find({ status: OfferStatus.PENDING })
        .sort({ expiresAt: 1 })
        .select('orderId riderId expiresAt')
        .lean<OpenOffer[]>()
        .exec();
      this.openOffers = read;
      read.catch(() => { this.openOffers = null; }); // so the next request tries again
    }
    const now = Date.now();
    const offers = await this.openOffers;
    return offers.filter((o) => o.riderId === riderId && o.expiresAt.getTime() > now);
  }
  
  /** Call after a commit that changed a rider's offers: tells the rider and drops the shared read. */
  offersChanged(riderId: string): void {
    this.openOffers = null;
    trackingHub.offersChanged(riderId);
  }
}

export const offerService = new OfferService();
