import { Response, NextFunction } from 'express';
import { riderService } from './rider.service';
import { AuthRequest } from '../../middleware/auth';

export class RiderController {
  async updateAvailability(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const riderId = req.user!.userId;
      const { isOnline } = req.body;
      
      const rider = await riderService.updateAvailability(riderId, isOnline);
      
      res.json({
        riderId: rider._id,
        isOnline: rider.isOnline,
        availableCapacityUnits: rider.availableCapacityUnits,
      });
    } catch (error) {
      next(error);
    }
  }
  
  async sendLocationPing(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const riderId = req.user!.userId;
      const { latitude, longitude, recordedAt } = req.body;
      
      const receivedAt = new Date();
      const deviceTimestamp = recordedAt ? new Date(recordedAt) : receivedAt;
      
      await riderService.updateLocation(riderId, longitude, latitude, deviceTimestamp);
      
      res.json({
        accepted: true,
        receivedAt,
      });
    } catch (error) {
      next(error);
    }
  }
  
  async getProfile(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const riderId = req.user!.userId;
      const rider = await riderService.getRider(riderId);
      
      res.json({
        riderId: rider._id,
        name: rider.name,
        isOnline: rider.isOnline,
        location: rider.location,
        lastPingAt: rider.lastPingAt,
        totalCapacityUnits: rider.totalCapacityUnits,
        availableCapacityUnits: rider.availableCapacityUnits,
      });
    } catch (error) {
      next(error);
    }
  }
}

export const riderController = new RiderController();
