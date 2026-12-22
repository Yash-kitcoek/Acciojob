import mongoose from 'mongoose';
import { Order } from '../orders/order.model';
import { Rider } from '../riders/rider.model';
import { Assignment } from './assignment.model';
import { DispatchAttempt } from './dispatch-attempt.model';
import { AssignmentStatus, DispatchStatus, OrderStatus } from '../../shared/types';
import { riderService } from '../riders/rider.service';
import { trackingGateway } from '../tracking/tracking.gateway';
import { logger } from '../../shared/logger';
import { env } from '../../config/env';

export interface DispatchResult {
  success: boolean;
  orderId: string;
  riderId?: string;
  reason: string;
  retry?: boolean; // true when a later attempt could still assign the order
  error?: string;
}

export class AssignmentService {
  /**
   * Core dispatch logic with atomic capacity reservation.
   * This method ensures:
   * 1. No duplicate assignments (unique index on orderId)
   * 2. Capacity never overbooked (conditional atomic decrement)
   * 3. Transaction ensures consistency across order, rider, assignment
   */
  async dispatchOrder(orderId: string, attemptNo: number = 1): Promise<DispatchResult> {
    const session = await mongoose.startSession();
    
    try {
      // Step 1: Load order and validate it's dispatchable
      const order = await Order.findById(orderId).session(session);
      
      if (!order) {
        return { success: false, orderId, reason: 'Order not found' };
      }
      
      if (order.status !== OrderStatus.READY) {
        return { success: false, orderId, reason: `Order status is ${order.status}` };
      }
      
      if (order.assignedRiderId) {
        return { success: false, orderId, reason: 'Order already assigned' };
      }
      
      // Step 2: Find nearby eligible riders
      const [pickupLng, pickupLat] = order.restaurantLocation.coordinates;
      // Double the search radius on every attempt, up to the configured maximum
      const radius = Math.min(
        env.DISPATCH_INITIAL_RADIUS_METERS * 2 ** (attemptNo - 1),
        env.DISPATCH_MAX_RADIUS_METERS
      );
      
      const candidates = await riderService.findNearbyEligibleRiders(
        pickupLng,
        pickupLat,
        order.capacityUnits,
        radius,
        env.DISPATCH_MAX_CANDIDATES
      );
      
      await DispatchAttempt.create({
        orderId,
        attemptNo,
        reason: 'Dispatch attempt',
        candidateCount: candidates.length,
      });
      
      if (candidates.length === 0) {
        return {
          success: false,
          orderId,
          reason: 'No eligible riders within radius',
          retry: true,
        };
      }
      
      // Step 3: Try to assign to nearest rider with atomic reservation
      for (const candidate of candidates) {
        try {
          session.startTransaction();
          
          // Critical: Conditional atomic capacity decrement
          // This prevents overbooking - the update only succeeds if ALL conditions are still true
          const freshnessCutoff = new Date(Date.now() - env.LOCATION_TTL_SECONDS * 1000);
          
          const riderUpdateResult = await Rider.updateOne(
            {
              _id: candidate._id,
              isOnline: true,
              lastPingAt: { $gte: freshnessCutoff },
              availableCapacityUnits: { $gte: order.capacityUnits },
            },
            {
              $inc: { availableCapacityUnits: -order.capacityUnits },
            },
            { session }
          );
          
          // If matchedCount is 0, rider no longer eligible (another worker took capacity, or went offline)
          if (riderUpdateResult.matchedCount === 0) {
            await session.abortTransaction();
            logger.debug('Rider no longer eligible, trying next', {
              riderId: candidate._id,
              orderId,
            });
            continue;
          }
          
          // Step 4: Create assignment
          await Assignment.create(
            [
              {
                orderId: order._id.toString(),
                riderId: candidate._id.toString(),
                reservedUnits: order.capacityUnits,
                status: AssignmentStatus.ASSIGNED,
              },
            ],
            { session }
          );
          
          // Step 5: Update order
          // Conditional: the order may have been cancelled since it was loaded
          const orderUpdateResult = await Order.updateOne(
            { _id: order._id, status: OrderStatus.READY, assignedRiderId: null },
            { dispatchStatus: DispatchStatus.ASSIGNED, assignedRiderId: candidate._id.toString() },
            { session }
          );
          
          if (orderUpdateResult.matchedCount === 0) {
            await session.abortTransaction();
            return { success: false, orderId, reason: 'Order no longer dispatchable' };
          }
          
          await DispatchAttempt.create(
            [
              {
                orderId,
                attemptNo,
                reason: 'Assignment successful',
                candidateCount: candidates.length,
                selectedRiderId: candidate._id.toString(),
                success: true,
              },
            ],
            { session }
          );
          
          await session.commitTransaction();
          
          logger.info('Order assigned successfully', {
            orderId,
            riderId: candidate._id,
            reservedCapacity: order.capacityUnits,
          });
          trackingGateway.broadcastOrderUpdate(orderId, DispatchStatus.ASSIGNED);
          
          return {
            success: true,
            orderId,
            riderId: candidate._id.toString(),
            reason: 'Assignment successful',
          };
        } catch (error: any) {
          await session.abortTransaction();
          
          // Handle duplicate key error from unique index on orderId
          if (error.code === 11000 && error.keyPattern?.orderId) {
            logger.info('Assignment already exists (idempotent success)', { orderId });
            
            // Re-read the existing assignment
            const existing = await Assignment.findOne({ orderId });
            if (existing) {
              return {
                success: true,
                orderId,
                riderId: existing.riderId,
                reason: 'Assignment already exists (idempotent)',
              };
            }
          }
          
          // If it's a transient error, continue to next candidate
          logger.warn('Assignment attempt failed for candidate', {
            orderId,
            riderId: candidate._id,
            error: error.message,
          });
        }
      }
      
      // All candidates failed
      return {
        success: false,
        orderId,
        reason: 'All candidate assignments failed',
        retry: true,
      };
    } catch (error: any) {
      logger.error('Dispatch failed', { orderId, error: error.message, stack: error.stack });
      return {
        success: false,
        orderId,
        reason: 'Dispatch error',
        retry: true,
        error: error.message,
      };
    } finally {
      session.endSession();
    }
  }
  
  async getAssignmentByOrder(orderId: string) {
    return Assignment.findOne({ orderId });
  }
  
  async getAssignmentsByRider(riderId: string, status?: AssignmentStatus) {
    const filter: any = { riderId };
    if (status) {
      filter.status = status;
    }
    return Assignment.find(filter).sort({ assignedAt: -1 });
  }
}

export const assignmentService = new AssignmentService();
