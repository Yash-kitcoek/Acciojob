import { Response, NextFunction } from 'express';
import { trackingService } from './tracking.service';
import { AuthRequest } from '../../middleware/auth';
import { Order } from '../orders/order.model';
import { ForbiddenError } from '../../shared/errors';

export class TrackingController {
  async getTracking(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { orderId } = req.params;
      
      // Authorization check
      if (req.user!.role === 'customer') {
        const order = await Order.findById(orderId);
        if (order && order.customerId !== req.user!.userId) {
          throw new ForbiddenError('You can only track your own orders');
        }
      }
      
      const snapshot = await trackingService.getTrackingSnapshot(orderId);
      
      res.json(snapshot);
    } catch (error) {
      next(error);
    }
  }
}

export const trackingController = new TrackingController();
