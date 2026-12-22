import mongoose from 'mongoose';
import { Order, IOrder } from './order.model';
import { OutboxEvent } from '../../events/outbox.model';
import { OrderStatus, EventType, GeoPoint } from '../../shared/types';
import { NotFoundError, ValidationError } from '../../shared/errors';
import { logger } from '../../shared/logger';

export interface CreateOrderDTO {
  customerId: string;
  restaurantLocation: GeoPoint;
  deliveryLocation: GeoPoint;
  capacityUnits: number;
}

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
        throw new ValidationError(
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
      
      return order;
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      session.endSession();
    }
  }
  
  async updateOrderStatus(
    orderId: string,
    status: OrderStatus,
    assignedRiderId?: string
  ): Promise<IOrder> {
    const order = await Order.findById(orderId);
    
    if (!order) {
      throw new NotFoundError('Order');
    }
    
    order.status = status;
    if (assignedRiderId !== undefined) {
      order.assignedRiderId = assignedRiderId;
    }
    
    await order.save();
    logger.info('Order status updated', { orderId, status, assignedRiderId });
    
    return order;
  }
  
  async getOrdersByCustomer(customerId: string): Promise<IOrder[]> {
    return Order.find({ customerId }).sort({ createdAt: -1 });
  }
}

export const orderService = new OrderService();
