import { Response, NextFunction } from 'express';
import { orderService } from './order.service';
import { AuthRequest } from '../../middleware/auth';
import { ForbiddenError } from '../../shared/errors';

export class OrderController {
  async createOrder(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const customerId = req.user!.userId;
      
      const order = await orderService.createOrder({
        customerId,
        restaurantLocation: req.body.restaurantLocation,
        deliveryLocation: req.body.deliveryLocation,
        capacityUnits: req.body.capacityUnits,
      });
      
      res.status(201).json({
        orderId: order._id,
        status: order.status,
        createdAt: order.createdAt,
      });
    } catch (error) {
      next(error);
    }
  }
  
  async getOrder(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { orderId } = req.params;
      const order = await orderService.getOrder(orderId);
      
      // Authorization: customer can only see their own orders
      if (req.user!.role === 'customer' && order.customerId !== req.user!.userId) {
        throw new ForbiddenError('You can only access your own orders');
      }
      
      res.json({
        orderId: order._id,
        customerId: order.customerId,
        restaurantLocation: order.restaurantLocation,
        deliveryLocation: order.deliveryLocation,
        capacityUnits: order.capacityUnits,
        status: order.status,
        assignedRiderId: order.assignedRiderId,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
      });
    } catch (error) {
      next(error);
    }
  }
  
  async markOrderReady(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { orderId } = req.params;
      const order = await orderService.markOrderReady(orderId);
      
      // Return 202 Accepted - work is queued, not complete
      res.status(202).json({
        orderId: order._id,
        status: order.status,
        dispatchStatus: 'QUEUED',
        message: 'Order dispatch queued',
      });
    } catch (error) {
      next(error);
    }
  }
  
  transitionOrder(action: 'pickup' | 'deliver' | 'cancel') {
    return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
      try {
        const order = await orderService.transitionOrder(req.params.orderId, action, req.user!);
        res.json({ orderId: order._id, status: order.status });
      } catch (error) {
        next(error);
      }
    };
  }
  
  async getMyOrders(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const customerId = req.user!.userId;
      const orders = await orderService.getOrdersByCustomer(customerId);
      
      res.json({
        orders: orders.map((order) => ({
          orderId: order._id,
          status: order.status,
          assignedRiderId: order.assignedRiderId,
          createdAt: order.createdAt,
        })),
      });
    } catch (error) {
      next(error);
    }
  }
}

export const orderController = new OrderController();
