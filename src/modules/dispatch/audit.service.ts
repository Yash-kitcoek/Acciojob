import { logger } from '../../shared/logger';
import { isFresh } from '../riders/rider.model';
import { riderService } from '../riders/rider.service';
import { CandidateReason, DispatchAttempt, ICandidate, IDispatchAttempt, LostOffer } from './dispatch-attempt.model';

interface Search {
  orderId: string;
  attemptNo: number;
  pickup: [number, number];
  requiredUnits: number;
  radiusMeters: number;
  alreadyOffered: string[];
  tried: ICandidate[]; // eligible riders in the order they were tried
  waitedMs?: number;
}

const MAX_SKIPPED = 10; // the nearest ones; more would make every record of a busy area large

/**
 * Records why each rider was chosen or passed over. Runs after the offer is committed and never
 * throws, so a problem here cannot undo or delay a dispatch decision.
 */
export class AuditService {
  async recordSearch(search: Search): Promise<void> {
    try {
      const chosen = search.tried.find(({ decision }) => decision === 'OFFERED');
      // Only riders nearer than the chosen one need an explanation
      const nearer = await riderService.findNearbyRiders(
        search.pickup,
        chosen?.distanceMeters ?? search.radiusMeters,
        search.tried.map(({ riderId }) => riderId),
        MAX_SKIPPED
      );
      const skipped = nearer.map((rider): ICandidate => {
        const skip = (reason: CandidateReason): ICandidate => ({
          riderId: rider.id,
          distanceMeters: rider.distanceMeters,
          decision: 'SKIPPED',
          reason,
        });
        if (search.alreadyOffered.includes(rider.id)) return skip('ALREADY_OFFERED');
        if (!rider.isOnline) return skip('OFFLINE');
        if (!isFresh(rider)) return skip('STALE_LOCATION');
        if (rider.availableCapacityUnits < search.requiredUnits) return skip('INSUFFICIENT_CAPACITY');
        if (chosen?.reason === 'SAME_ROUTE') return skip('BATCH_PREFERRED');
        return skip('RESERVATION_CONFLICT'); // became free only after the search
      });
      
      await DispatchAttempt.create({
        orderId: search.orderId,
        attemptNo: search.attemptNo,
        outcome: chosen ? 'OFFERED' : 'NO_CANDIDATES',
        radiusMeters: search.radiusMeters,
        waitedMs: search.waitedMs,
        candidates: [...skipped, ...search.tried].sort((a, b) => a.distanceMeters! - b.distanceMeters!),
      });
    } catch (error) {
      logger.error('Failed to record dispatch decision', { orderId: search.orderId, error });
    }
  }
  
  async recordLostOffer(orderId: string, riderId: string, reason: LostOffer): Promise<void> {
    try {
      await DispatchAttempt.create({
        orderId,
        attemptNo: 0,
        outcome: reason,
        candidates: [{ riderId, decision: 'SKIPPED', reason }],
      });
    } catch (error) {
      logger.error('Failed to record lost offer', { orderId, error });
    }
  }
  
  async getDecisions(orderId: string): Promise<IDispatchAttempt[]> {
    return DispatchAttempt.find({ orderId }).sort({ createdAt: 1 }).limit(100);
  }
}

export const auditService = new AuditService();
