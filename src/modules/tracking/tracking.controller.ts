import { Response, NextFunction } from 'express';
import { trackingHub } from './tracking.hub';
import { AuthRequest, canViewOrder } from '../../middleware/auth';
import { orderService } from '../orders/order.service';
import { ForbiddenError } from '../../shared/errors';

export class TrackingController {
  async trackOrder(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const order = await orderService.getOrder(req.params.id);
      if (!canViewOrder(req.user!, order)) {
        throw new ForbiddenError('You can only track your own orders');
      }
      await trackingHub.addClient(`order:${order.id}`, res, req.user!.exp);
    } catch (error) {
      next(error);
    }
  }
}

export const trackingController = new TrackingController();
