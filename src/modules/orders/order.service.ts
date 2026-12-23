import { createHash } from 'crypto';
import mongoose, { ClientSession } from 'mongoose';
import { Order, IOrder, IOrderItem } from './order.model';
import { IdempotencyRecord } from './idempotency.model';
import { OutboxEvent } from '../../events/outbox.model';
import { Assignment } from '../dispatch/assignment.model';
import { IOffer } from '../dispatch/offer.model';
import { wakeOrdersNear } from '../dispatch/wake';
import { offerService } from '../dispatch/offer.service';
import { Restaurant } from '../restaurants/restaurant.model';
import { Rider } from '../riders/rider.model';
import { trackingHub } from '../tracking/tracking.hub';
import {
  AssignmentStatus,
  DispatchStatus,
  EventType,
  JWTPayload,
  OfferStatus,
  OrderStatus,
} from '../../shared/types';
import { AppError, ConflictError, ForbiddenError, isDuplicateKey, NotFoundError } from '../../shared/errors';
import { logger } from '../../shared/logger';

export interface CreateOrderDTO {
  restaurant_id: string;
  items: IOrderItem[];
  delivery_location: { lat: number; lng: number };
}

type Role = JWTPayload['role'];

/**
 * The only legal moves, and who may make them from each state. PLACED to ACCEPTED is
 * missing on purpose: only a verified payment does that (payment.service.ts).
 */
const TRANSITIONS: Partial<Record<OrderStatus, Partial<Record<OrderStatus, Role[]>>>> = {
  [OrderStatus.PLACED]: {
    [OrderStatus.CANCELLED]: ['customer', 'restaurant', 'admin'],
  },
  [OrderStatus.ACCEPTED]: {
    [OrderStatus.READY]: ['restaurant', 'admin'],
    [OrderStatus.CANCELLED]: ['customer', 'restaurant', 'admin'],
  },
  [OrderStatus.READY]: {
    [OrderStatus.PICKED_UP]: ['rider', 'admin'],
    [OrderStatus.CANCELLED]: ['restaurant', 'admin'],
  },
  [OrderStatus.PICKED_UP]: {
    [OrderStatus.DELIVERED]: ['rider', 'admin'],
  },
};

/** From, to and timestamp of the assignment change that belongs to an order change. */
const ASSIGNMENT_CHANGES: Partial<Record<OrderStatus, [AssignmentStatus, AssignmentStatus, string]>> = {
  [OrderStatus.PICKED_UP]: [AssignmentStatus.ASSIGNED, AssignmentStatus.PICKED_UP, 'pickedUpAt'],
  [OrderStatus.DELIVERED]: [AssignmentStatus.PICKED_UP, AssignmentStatus.COMPLETED, 'completedAt'],
  [OrderStatus.CANCELLED]: [AssignmentStatus.ASSIGNED, AssignmentStatus.CANCELLED, 'cancelledAt'],
};

function isOwner(actor: JWTPayload, order: IOrder): boolean {
  switch (actor.role) {
    case 'admin':
      return true;
    case 'customer':
      return order.customerId === actor.userId;
    case 'restaurant':
      return order.restaurantId === actor.userId;
    case 'rider':
      return order.assignedRiderId === actor.userId;
  }
}

/** Whether this role may ever make this move; checked before state so it answers 403, not 409. */
function mayRequest(role: Role, to: OrderStatus): boolean {
  return Object.values(TRANSITIONS).some((moves) => moves[to]?.includes(role));
}

export class OrderService {
  /** Returns the order and whether it already existed for this Idempotency-Key. */
  async createOrder(
    customerId: string,
    dto: CreateOrderDTO,
    idempotencyKey: string
  ): Promise<{ order: IOrder; replayed: boolean }> {
    const requestHash = createHash('sha256').update(JSON.stringify(dto)).digest('hex');
    
    try {
      const order = await mongoose.connection.transaction(async (session) => {
        const restaurant = await Restaurant.findById(dto.restaurant_id).session(session);
        if (!restaurant) {
          throw new NotFoundError('Restaurant');
        }
        
        const { lat, lng } = dto.delivery_location;
        const [order] = await Order.create(
          [
            {
              customerId,
              restaurantId: restaurant.id,
              items: dto.items,
              total: dto.items.reduce((sum, item) => sum + item.price * item.quantity, 0),
              restaurantLocation: restaurant.location,
              deliveryLocation: { type: 'Point', coordinates: [lng, lat] },
            },
          ],
          { session }
        );
        
        await IdempotencyRecord.create(
          [{ customerId, key: idempotencyKey, requestHash, orderId: order.id }],
          { session }
        );
        return order;
      });
      
      logger.info('Order created', { orderId: order.id });
      return { order, replayed: false };
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      
      const existing = await IdempotencyRecord.findOne({ customerId, key: idempotencyKey });
      if (!existing) throw error;
      if (existing.requestHash !== requestHash) {
        throw new ConflictError(
          'Idempotency-Key was already used with a different request',
          'IDEMPOTENCY_KEY_REUSED'
        );
      }
      return { order: await this.getOrder(existing.orderId), replayed: true };
    }
  }
  
  async getOrder(orderId: string): Promise<IOrder> {
    const order = await Order.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order');
    }
    return order;
  }
  
  /**
   * Every status change except payment goes through here. Order, assignment, capacity and
   * the dispatch event commit together, so capacity is released exactly once.
   */
  async updateStatus(orderId: string, to: OrderStatus, actor: JWTPayload): Promise<IOrder> {
    let cancelledOffer: IOffer | null = null;
    const order = await mongoose.connection.transaction(async (session) => {
      const order = await Order.findById(orderId).session(session);
      if (!order) {
        throw new NotFoundError('Order');
      }
      if (!isOwner(actor, order)) {
        throw new ForbiddenError('You cannot change this order');
      }
      if (to === OrderStatus.ACCEPTED && order.status === OrderStatus.PLACED) {
        throw new ConflictError('Order is accepted only after payment succeeds', 'PAYMENT_REQUIRED');
      }
      if (to !== OrderStatus.ACCEPTED && !mayRequest(actor.role, to)) {
        throw new ForbiddenError(`A ${actor.role} cannot set status ${to}`);
      }
      
      const allowed = TRANSITIONS[order.status]?.[to]?.includes(actor.role);
      const missingRider = to === OrderStatus.PICKED_UP && !order.assignedRiderId;
      if (!allowed || missingRider) {
        throw new ConflictError(
          missingRider ? 'Order has no assigned rider' : `Cannot move order from ${order.status} to ${to}`,
          'ILLEGAL_TRANSITION'
        );
      }
      
      order.status = to;
      if (to === OrderStatus.READY) {
        order.dispatchStatus = DispatchStatus.QUEUED;
        order.readyAt = new Date();
        await OutboxEvent.create(
          [{ aggregateId: orderId, eventType: EventType.ORDER_READY, payload: { orderId } }],
          { session }
        );
      }
      if (to === OrderStatus.CANCELLED) {
        cancelledOffer = await offerService.closePendingOffer(
          { orderId },
          OfferStatus.CANCELLED,
          session
        );
        order.dispatchStatus = DispatchStatus.NOT_QUEUED;
      }
      await order.save({ session });
      await this.updateAssignment(order, session);
      return order;
    });
    
    // TypeScript cannot see the assignment inside the callback above
    const { riderId } = (cancelledOffer as IOffer | null) ?? {};
    if (riderId) offerService.offersChanged(riderId);
    logger.info('Order status updated', { orderId, status: order.status, actor: actor.userId });
    trackingHub.orderChanged(orderId);
    // Delivered or cancelled: the rider has a free slot again
    const freed = riderId ?? (ASSIGNMENT_CHANGES[to] && to !== OrderStatus.PICKED_UP && order.assignedRiderId);
    if (freed) void wakeOrdersNear(freed);
    return order;
  }
  
  /** Searches for a rider again on request, for an order whose own search has stopped. */
  async searchAgain(orderId: string, actor: JWTPayload): Promise<void> {
    if (!isOwner(actor, await this.getOrder(orderId))) {
      throw new ForbiddenError('You cannot change this order');
    }
    await mongoose.connection.transaction(async (session) => {
      const { matchedCount } = await Order.updateOne(
        {
          _id: orderId,
          status: OrderStatus.READY,
          assignedRiderId: null,
          dispatchStatus: { $ne: DispatchStatus.OFFER_PENDING },
        },
        { dispatchStatus: DispatchStatus.QUEUED },
        { session }
      );
      if (matchedCount === 0) {
        throw new ConflictError('Order is not waiting for a rider', 'NOT_WAITING_FOR_RIDER');
      }
      await OutboxEvent.create(
        [{ aggregateId: orderId, eventType: EventType.SEARCH_REQUESTED, payload: { orderId } }],
        { session }
      );
    });
  }
  
  /** Moves the assignment along with its order. If the two disagree, neither changes. */
  private async updateAssignment(order: IOrder, session: ClientSession) {
    const change = ASSIGNMENT_CHANGES[order.status];
    if (!change || !order.assignedRiderId) return; // no rider yet, so there is nothing to move
    
    const [from, to, timestamp] = change;
    const assignment = await Assignment.findOneAndUpdate(
      { orderId: order.id, riderId: order.assignedRiderId, status: from },
      { status: to, [timestamp]: new Date() },
      { session }
    );
    if (!assignment) {
      logger.error('Order and assignment disagree', { orderId: order.id, expected: from, requested: order.status });
      throw new AppError('Order and assignment disagree, so nothing was changed', 500, 'ASSIGNMENT_INCONSISTENT');
    }
    
    if (order.status !== OrderStatus.PICKED_UP) {
      await Rider.updateOne(
        { _id: assignment.riderId },
        { $inc: { availableCapacityUnits: assignment.reservedUnits } },
        { session }
      );
    }
  }
  
  async getOrdersByCustomer(customerId: string): Promise<IOrder[]> {
    return Order.find({ customerId }).sort({ createdAt: -1 }).limit(100);
  }
}

export const orderService = new OrderService();
