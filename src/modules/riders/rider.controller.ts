import { Response, NextFunction } from 'express';
import { IRider, isFresh } from './rider.model';
import { riderService } from './rider.service';
import { AuthRequest } from '../../middleware/auth';
import { trackingHub } from '../tracking/tracking.hub';
import { offerService } from '../dispatch/offer.service';

/** What dispatch sees: a rider who switched on but fell silent for 60 seconds is offline. */
const statusOf = (rider: IRider) =>
  rider.isOnline && isFresh(rider) ? 'ONLINE' : 'OFFLINE';

export class RiderController {
  async updateAvailability(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const riderId = req.user!.userId;
      const { isOnline } = req.body;
      
      const rider = isOnline
        ? await riderService.goOnline(riderId)
        : await offerService.takeRiderOffline(riderId);
      
      res.json({
        riderId: rider._id,
        isOnline: rider.isOnline,
        status: statusOf(rider),
        availableCapacityUnits: rider.availableCapacityUnits,
      });
    } catch (error) {
      next(error);
    }
  }
  
  async sendLocationPing(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { lat, lng, timestamp } = req.body;
      const receivedAt = new Date();
      const recordedAt = timestamp ? new Date(timestamp) : receivedAt;
      
      // accepted is false for a position that is older than the stored one, or 60 seconds old
      const accepted = await riderService.updateLocation(req.params.id, lng, lat, recordedAt);
      res.json({ accepted, received_at: receivedAt });
    } catch (error) {
      next(error);
    }
  }
  
  async getOffers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const offers = await offerService.getOpenOffers(req.params.id);
      res.json({ offers: offers.map((o) => ({ offer_id: o._id, order_id: o.orderId })) });
    } catch (error) {
      next(error);
    }
  }
  
  async streamOffers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      await trackingHub.addClient(`rider:${req.params.id}`, res, req.user!.exp);
    } catch (error) {
      next(error);
    }
  }
  
  async acceptOffer(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const offer = await offerService.acceptOffer(req.params.offerId, req.params.id);
      res.json({ offer_id: offer.id, order_id: offer.orderId, status: offer.status });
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
        status: statusOf(rider),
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
