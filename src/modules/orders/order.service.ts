import mongoose from 'mongoose';
import { Order, IOrder } from './order.model';
import { OutboxEvent } from '../../events/outbox.model';
import { Assignment } from '../dispatch/assignment.model';
import { Rider } from '../riders/rider.model';
import { trackingGateway } from '../tracking/tracking.gateway';
import { AssignmentStatus, OrderStatus, EventType, GeoPoint, JWTPayload } from '../../shared/types';
import { ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors';
import { logger } from '../../shared/logger';

export interface CreateOrderDTO {
  customerId: string;
  restaurantLocation: GeoPoint;
  deliveryLocation: GeoPoint;
  capacityUnits: number;
}

type OrderAction = 'pickup' | 'deliver' | 'cancel';

const TRANSITIONS: Record<
  OrderAction,
  {
    from: OrderStatus[];
    to: OrderStatus;
    assignment: AssignmentStatus;
    timestamp: 'pickedUpAt' | 'completedAt' | 'cancelledAt';
    releasesCapacity: boolean;
  }
> = {
  pickup: {
    from: [OrderStatus.ASSIGNED],
    to: OrderStatus.PICKED_UP,
    assignment: AssignmentStatus.PICKED_UP,
    timestamp: 'pickedUpAt',
    releasesCapacity: false,
  },
  deliver: {
    from: [OrderStatus.PICKED_UP],
    to: OrderStatus.DELIVERED,
    assignment: AssignmentStatus.COMPLETED,
    timestamp: 'completedAt',
    releasesCapacity: true,
  },
  cancel: {
    from: [
      OrderStatus.CREATED,
      OrderStatus.PREPARING,
      OrderStatus.READY_FOR_DISPATCH,
      OrderStatus.ASSIGNED,
    ],
    to: OrderStatus.CANCELLED,
    assignment: AssignmentStatus.CANCELLED,
    timestamp: 'cancelledAt',
    releasesCapacity: true,
  },
};

export class OrderService {
  async createOrder(dto: CreateOrderDTO): Promise<IOrder> {
    const order = await Order.create(dto);
    logger.info('Order created', { orderId: order._id });
    return order;
  }
  
  async getOrder(orderId: string): Promise<IOrder> {
    const order = await Order.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order');
    }
    return order;
  }
  
  async markOrderReady(orderId: string): Promise<IOrder> {
    const session = await mongoose.startSession();
    session.startTransaction();
    
    try {
      const order = await Order.findById(orderId).session(session);
      
      if (!order) {
        throw new NotFoundError('Order');
      }
      
      // Validate state transition
      if (order.status !== OrderStatus.PREPARING && order.status !== OrderStatus.CREATED) {
        throw new ConflictError(
          `Cannot mark order as ready from status: ${order.status}`
        );
      }
      
      // Update order status
      order.status = OrderStatus.READY_FOR_DISPATCH;
      await order.save({ session });
      
      // Create outbox event in same transaction
      await OutboxEvent.create(
        [
          {
            aggregateId: order._id.toString(),
            eventType: EventType.ORDER_READY,
            payload: {
              orderId: order._id.toString(),
              restaurantLocation: order.restaurantLocation,
              deliveryLocation: order.deliveryLocation,
              capacityUnits: order.capacityUnits,
            },
          },
        ],
        { session }
      );
      
      await session.commitTransaction();
      logger.info('Order marked ready', { orderId: order._id });
      trackingGateway.broadcastOrderUpdate(orderId, order.status);
      
      return order;
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      session.endSession();
    }
  }
  
  /**
   * Move an order through pickup, delivery or cancellation. Order, assignment and
   * rider capacity commit together, so reserved capacity is released exactly once.
   */
  async transitionOrder(orderId: string, action: OrderAction, actor: JWTPayload): Promise<IOrder> {
    const transition = TRANSITIONS[action];
    
    const order = await mongoose.connection.transaction(async (session) => {
      const order = await Order.findById(orderId).session(session);
      
      if (!order) {
        throw new NotFoundError('Order');
      }
      
      const ownerId = action === 'cancel' ? order.customerId : order.assignedRiderId;
      if (actor.role !== 'admin' && ownerId !== actor.userId) {
        throw new ForbiddenError(`You cannot ${action} this order`);
      }
      
      if (!transition.from.includes(order.status)) {
        throw new ConflictError(`Cannot ${action} order from status: ${order.status}`);
      }
      
      order.status = transition.to;
      await order.save({ session });
      
      const assignment = await Assignment.findOneAndUpdate(
        { orderId },
        { status: transition.assignment, [transition.timestamp]: new Date() },
        { session }
      );
      
      if (assignment && transition.releasesCapacity) {
        await Rider.updateOne(
          { _id: assignment.riderId },
          { $inc: { availableCapacityUnits: assignment.reservedUnits } },
          { session }
        );
      }
      
      return order;
    });
    
    logger.info('Order status updated', { orderId, status: order.status, actor: actor.userId });
    trackingGateway.broadcastOrderUpdate(orderId, order.status);
    return order;
  }
  
  async getOrdersByCustomer(customerId: string): Promise<IOrder[]> {
    return Order.find({ customerId }).sort({ createdAt: -1 });
  }
}

export const orderService = new OrderService();
