import mongoose, { ClientSession } from 'mongoose';
import { env } from '../../config/env';
import { OutboxEvent } from '../../events/outbox.model';
import { ConflictError, NotFoundError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { DispatchStatus, EventType, OfferStatus, OrderStatus } from '../../shared/types';
import { IOrder, Order } from '../orders/order.model';
import { IRider, Rider } from '../riders/rider.model';
import { riderService } from '../riders/rider.service';
import { trackingHub } from '../tracking/tracking.hub';
import { Assignment } from './assignment.model';
import { DispatchAttempt } from './dispatch-attempt.model';
import { IOffer, Offer } from './offer.model';

export interface DispatchResult {
  offer?: IOffer;
  reason: string;
  retry?: boolean; // true when a later attempt could still find a rider
}

/** An order that still needs a rider. Every write that depends on this repeats the condition. */
const needsRider = { status: OrderStatus.READY, assignedRiderId: null };

type OpenOffer = Pick<IOffer, 'orderId' | 'riderId' | 'expiresAt'> & { _id: unknown };

const OPEN_OFFERS_MAX_AGE_MS = 500;

export class OfferService {
  private openOffers: Promise<OpenOffer[]> | null = null;
  private openOffersReadAt = 0;
  
  /**
   * Offers a ready order to the nearest eligible rider who has not had a turn yet.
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
    
    // Double the search radius on every attempt, up to the configured maximum
    const radius = Math.min(
      env.DISPATCH_INITIAL_RADIUS_METERS * 2 ** (attemptNo - 1),
      env.DISPATCH_MAX_RADIUS_METERS
    );
    const candidates = await riderService.findNearbyEligibleRiders(
      order.restaurantLocation.coordinates,
      order.capacityUnits,
      radius,
      await Offer.distinct('riderId', { orderId })
    );
    
    for (const rider of candidates) {
      const result = await this.createOffer(order, rider, attemptNo, candidates.length);
      if (result?.offer) this.forgetOpenOffers();
      if (result) return result;
    }
    
    await Promise.all([
      Order.updateOne(
        { _id: orderId, ...needsRider, dispatchStatus: { $ne: DispatchStatus.OFFER_PENDING } },
        { dispatchStatus: DispatchStatus.NO_RIDER_AVAILABLE }
      ),
      DispatchAttempt.create({
        orderId,
        attemptNo,
        reason: 'No eligible rider',
        candidateCount: candidates.length,
      }),
    ]);
    
    const waitedMs = Date.now() - (order.readyAt ?? order.updatedAt).getTime();
    return { reason: 'No eligible rider', retry: waitedMs < env.DISPATCH_GIVE_UP_MINUTES * 60000 };
  }
  
  /** Reserves a slot and creates the offer together. Returns null when this rider is not free. */
  private async createOffer(
    order: IOrder,
    rider: IRider,
    attemptNo: number,
    candidateCount: number
  ): Promise<DispatchResult | null> {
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
            _id: rider._id,
            isOnline: true,
            lastPingAt: { $gte: new Date(Date.now() - env.LOCATION_TTL_SECONDS * 1000) },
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
        if (updated.matchedCount === 0) {
          await session.abortTransaction(); // gives the slot back
          return { reason: 'Order no longer needs a rider' };
        }
        
        const [offer] = await Offer.create(
          [
            {
              orderId: order.id,
              riderId: rider.id,
              reservedUnits: order.capacityUnits,
              expiresAt: new Date(Date.now() + env.OFFER_TTL_SECONDS * 1000),
            },
          ],
          { session }
        );
        await DispatchAttempt.create(
          [
            {
              orderId: order.id,
              attemptNo,
              reason: 'Offered',
              candidateCount,
              selectedRiderId: rider.id,
              success: true,
            },
          ],
          { session }
        );
        logger.info('Order offered', { orderId: order.id, riderId: rider.id, offerId: offer.id });
        return { offer, reason: 'Offered' };
      });
    } catch (error: any) {
      if (error.code === 11000) return { reason: 'Order already has a live offer' };
      throw error;
    }
  }
  
  /**
   * The only way an order gets a rider. Accept, expiry and cancel all change the same offer
   * document from PENDING, so exactly one of them wins however close together they run.
   */
  async acceptOffer(offerId: string, riderId: string): Promise<IOffer> {
    const offer = await mongoose.connection.transaction(async (session) => {
      const now = new Date();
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
      return offer!;
    });
    
    this.forgetOpenOffers();
    logger.info('Offer accepted', { orderId: offer.orderId, riderId, offerId });
    trackingHub.notify(offer.orderId);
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
  
  private async expireOffer({ id, orderId }: IOffer): Promise<void> {
    await mongoose.connection.transaction(async (session) => {
      if (!(await this.closePendingOffer({ _id: id }, OfferStatus.EXPIRED, session))) return;
      
      const updated = await Order.updateOne(
        { _id: orderId, ...needsRider },
        { dispatchStatus: DispatchStatus.QUEUED },
        { session }
      );
      if (updated.matchedCount > 0) {
        await OutboxEvent.create(
          [{ aggregateId: orderId, eventType: EventType.OFFER_EXPIRED, payload: { orderId } }],
          { session }
        );
      }
    });
  }
  
  /** Ends a live offer and gives its slot back. The PENDING condition makes that happen once. */
  async closePendingOffer(
    filter: { _id: string } | { orderId: string },
    status: OfferStatus.EXPIRED | OfferStatus.CANCELLED,
    session: ClientSession
  ): Promise<boolean> {
    const offer = await Offer.findOneAndUpdate(
      { ...filter, status: OfferStatus.PENDING },
      { status, respondedAt: new Date() },
      { session }
    );
    if (!offer) return false;
    
    await Rider.updateOne(
      { _id: offer.riderId },
      { $inc: { availableCapacityUnits: offer.reservedUnits } },
      { session }
    );
    return true;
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
      read.catch(() => this.forgetOpenOffers()); // so the next request tries again
    }
    const now = Date.now();
    const offers = await this.openOffers;
    return offers.filter((o) => o.riderId === riderId && o.expiresAt.getTime() > now);
  }
  
  /** Call after changing offers, so this process never shows its own change late. */
  forgetOpenOffers(): void {
    this.openOffers = null;
  }
}

export const offerService = new OfferService();
