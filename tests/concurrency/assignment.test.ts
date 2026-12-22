import { describe, it, expect, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { Order } from '../../src/modules/orders/order.model';
import { Rider } from '../../src/modules/riders/rider.model';
import { Assignment } from '../../src/modules/dispatch/assignment.model';
import { assignmentService } from '../../src/modules/dispatch/assignment.service';
import { OrderStatus } from '../../src/shared/types';

describe('Concurrency: Assignment Safety', () => {
  beforeEach(async () => {
    await Promise.all([
      Order.deleteMany({}),
      Rider.deleteMany({}),
      Assignment.deleteMany({}),
    ]);
  });
  
  it('should prevent duplicate assignment - same order 100 times', async () => {
    // Create a rider
    const rider = await Rider.create({
      name: 'Test Rider',
      phoneNumber: '+911234567890',
      passwordHash: 'hash',
      isOnline: true,
      location: {
        type: 'Point',
        coordinates: [73.8567, 18.5204],
      },
      lastPingAt: new Date(),
      totalCapacityUnits: 10,
      availableCapacityUnits: 10,
    });
    
    // Create an order
    const order = await Order.create({
      customerId: 'customer-123',
      restaurantId: 'restaurant-1',
      total: 100,
      restaurantLocation: {
        type: 'Point',
        coordinates: [73.8567, 18.5204],
      },
      deliveryLocation: {
        type: 'Point',
        coordinates: [73.8600, 18.5250],
      },
      capacityUnits: 1,
      status: OrderStatus.READY,
    });
    
    // Dispatch the same order 100 times concurrently
    const attempts = Array.from({ length: 100 }, () =>
      assignmentService.dispatchOrder(order._id.toString())
    );
    
    const results = await Promise.allSettled(attempts);
    
    // Count successful dispatches
    const successful = results.filter((r) => r.status === 'fulfilled' && r.value.success);
    
    // Verify exactly one assignment exists
    const assignments = await Assignment.find({ orderId: order._id.toString() });
    expect(assignments).toHaveLength(1);
    
    // Verify rider capacity decremented exactly once
    const updatedRider = await Rider.findById(rider._id);
    expect(updatedRider!.availableCapacityUnits).toBe(9); // 10 - 1
    
    console.log(`✅ Duplicate prevention test passed: ${successful.length} successful, 1 assignment created`);
  }, 30000);
  
  it('should prevent capacity overbooking - two orders compete for final capacity', async () => {
    // Create a rider with limited capacity
    const rider = await Rider.create({
      name: 'Test Rider',
      phoneNumber: '+911234567891',
      passwordHash: 'hash',
      isOnline: true,
      location: {
        type: 'Point',
        coordinates: [73.8567, 18.5204],
      },
      lastPingAt: new Date(),
      totalCapacityUnits: 3,
      availableCapacityUnits: 3,
    });
    
    // Create two orders, each requiring 2 units
    const order1 = await Order.create({
      customerId: 'customer-123',
      restaurantId: 'restaurant-1',
      total: 100,
      restaurantLocation: {
        type: 'Point',
        coordinates: [73.8567, 18.5204],
      },
      deliveryLocation: {
        type: 'Point',
        coordinates: [73.8600, 18.5250],
      },
      capacityUnits: 2,
      status: OrderStatus.READY,
    });
    
    const order2 = await Order.create({
      customerId: 'customer-456',
      restaurantId: 'restaurant-1',
      total: 100,
      restaurantLocation: {
        type: 'Point',
        coordinates: [73.8567, 18.5204],
      },
      deliveryLocation: {
        type: 'Point',
        coordinates: [73.8600, 18.5250],
      },
      capacityUnits: 2,
      status: OrderStatus.READY,
    });
    
    // Dispatch both orders concurrently
    const [result1, result2] = await Promise.all([
      assignmentService.dispatchOrder(order1._id.toString()),
      assignmentService.dispatchOrder(order2._id.toString()),
    ]);
    
    // Exactly one should succeed
    const successCount = [result1, result2].filter((r) => r.success).length;
    expect(successCount).toBe(1);
    
    // Verify rider capacity is never negative
    const updatedRider = await Rider.findById(rider._id);
    expect(updatedRider!.availableCapacityUnits).toBeGreaterThanOrEqual(0);
    expect(updatedRider!.availableCapacityUnits).toBe(1); // 3 - 2 = 1
    
    console.log(`✅ Capacity safety test passed: capacity = ${updatedRider!.availableCapacityUnits}, never negative`);
  }, 30000);
});
