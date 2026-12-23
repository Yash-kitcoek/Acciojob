import { Response, NextFunction } from 'express';
import { IOrder } from './order.model';
import { orderService } from './order.service';
import { auditService } from '../dispatch/audit.service';
import { AuthRequest, canViewOrder } from '../../middleware/auth';
import { ForbiddenError } from '../../shared/errors';
import { DispatchStatus, GeoPoint } from '../../shared/types';

const latLng = ({ coordinates: [lng, lat] }: GeoPoint) => ({ lat, lng });

/** The public shape of an order. */
function toJson(order: IOrder) {
  return {
    id: order.id,
    status: order.status,
    total: order.total,
    payment_status: order.paymentStatus,
    dispatch_status: order.dispatchStatus,
    customer_id: order.customerId,
    restaurant_id: order.restaurantId,
    rider_id: order.assignedRiderId ?? null,
    items: order.items,
    pickup_location: latLng(order.restaurantLocation),
    delivery_location: latLng(order.deliveryLocation),
    created_at: order.createdAt,
    updated_at: order.updatedAt,
  };
}

export class OrderController {
  async createOrder(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { order, replayed } = await orderService.createOrder(
        req.user!.userId,
        req.body,
        req.get('Idempotency-Key')!.trim()
      );
      
      if (replayed) res.set('Idempotent-Replayed', 'true');
      res.status(201).json(toJson(order));
    } catch (error) {
      next(error);
    }
  }
  
  async getOrder(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const order = await orderService.getOrder(req.params.id);
      
      if (!canViewOrder(req.user!, order)) {
        throw new ForbiddenError('You can only access your own orders');
      }
      
      res.json(toJson(order));
    } catch (error) {
      next(error);
    }
  }
  
  async getDispatch(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const order = await orderService.getOrder(req.params.id);
      if (!canViewOrder(req.user!, order)) {
        throw new ForbiddenError('You can only access your own orders');
      }
      
      const decisions = await auditService.getDecisions(order.id);
      res.json({
        order_id: order.id,
        dispatch_status: order.dispatchStatus,
        decisions: decisions.map((d) => ({
          at: d.createdAt,
          outcome: d.outcome,
          attempt: d.attemptNo,
          waited_ms: d.waitedMs ?? null, // from ready to first offer
          radius_meters: d.radiusMeters ?? null,
          candidates: d.candidates.map((c) => ({
            rider_id: c.riderId,
            distance_meters: c.distanceMeters ?? null,
            decision: c.decision,
            reason: c.reason,
          })),
        })),
      });
    } catch (error) {
      next(error);
    }
  }
  
  async searchAgain(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      await orderService.searchAgain(req.params.id, req.user!);
      res.status(202).json({ order_id: req.params.id, dispatch_status: DispatchStatus.QUEUED });
    } catch (error) {
      next(error);
    }
  }
  
  async updateStatus(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(toJson(await orderService.updateStatus(req.params.id, req.body.status, req.user!)));
    } catch (error) {
      next(error);
    }
  }
  
  async getMyOrders(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const orders = await orderService.getOrdersByCustomer(req.user!.userId);
      res.json({ orders: orders.map(toJson) });
    } catch (error) {
      next(error);
    }
  }
}

export const orderController = new OrderController();
