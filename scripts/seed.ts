import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { Rider } from '../src/modules/riders/rider.model';
import { Restaurant } from '../src/modules/restaurants/restaurant.model';
import { Order } from '../src/modules/orders/order.model';
import { OrderStatus } from '../src/shared/types';
import { logger } from '../src/shared/logger';
import '../src/config/env';

async function seed() {
  try {
    const mongoUri = process.env.MONGODB_URI;
    if (!mongoUri) {
      throw new Error('MONGODB_URI not set');
    }
    
    await mongoose.connect(mongoUri);
    logger.info('Connected to MongoDB');
    
    // Clear existing data
    await Promise.all([
      Rider.deleteMany({}),
      Order.deleteMany({}),
      Restaurant.deleteMany({}),
    ]);
    
    logger.info('Cleared existing data');
    
    // Create demo riders
    const passwordHash = await bcrypt.hash('demo123', 10);
    
    const riders = await Rider.create([
      {
        _id: new mongoose.Types.ObjectId('673d4f8e1234567890abcd01'),
        name: 'John Rider',
        phoneNumber: '+919876543210',
        passwordHash,
        isOnline: true,
        location: {
          type: 'Point',
          coordinates: [73.8567, 18.5204], // Pune center
        },
        lastPingAt: new Date(),
        totalCapacityUnits: 5,
        availableCapacityUnits: 5,
      },
      {
        _id: new mongoose.Types.ObjectId('673d4f8e1234567890abcd02'),
        name: 'Sarah Rider',
        phoneNumber: '+919876543211',
        passwordHash,
        isOnline: true,
        location: {
          type: 'Point',
          coordinates: [73.8600, 18.5250], // ~700m away
        },
        lastPingAt: new Date(),
        totalCapacityUnits: 3,
        availableCapacityUnits: 3,
      },
      {
        _id: new mongoose.Types.ObjectId('673d4f8e1234567890abcd03'),
        name: 'Mike Rider',
        phoneNumber: '+919876543212',
        passwordHash,
        isOnline: false,
        location: {
          type: 'Point',
          coordinates: [73.8500, 18.5180],
        },
        lastPingAt: new Date(Date.now() - 60000),
        totalCapacityUnits: 4,
        availableCapacityUnits: 4,
      },
    ]);
    
    logger.info(`✅ Created ${riders.length} riders`);
    
    const restaurant = await Restaurant.create({
      _id: new mongoose.Types.ObjectId('673d4f8e1234567890abce01'),
      name: 'Demo Restaurant',
      location: { type: 'Point', coordinates: [73.8567, 18.5204] },
    });
    
    // Create demo order
    const order = await Order.create({
      _id: new mongoose.Types.ObjectId('673d4f8e1234567890abc001'),
      customerId: 'customer-demo-123',
      restaurantId: restaurant.id,
      items: [{ name: 'Paneer thali', quantity: 1, price: 24900 }],
      total: 24900,
      restaurantLocation: restaurant.location,
      deliveryLocation: {
        type: 'Point',
        coordinates: [73.8700, 18.5300],
      },
      status: OrderStatus.PLACED,
    });
    
    logger.info('✅ Created demo order:', order._id);
    
    logger.info('\n📋 Demo Data:');
    logger.info('Rider IDs:');
    riders.forEach((r) => logger.info(`  - ${r._id} (${r.name}, online: ${r.isOnline})`));
    logger.info(`\nOrder ID: ${order._id}`);
    logger.info(`Phone: +919876543210, Password: demo123`);
    
    await mongoose.disconnect();
    process.exit(0);
  } catch (error) {
    logger.error('Seed failed:', error);
    process.exit(1);
  }
}

seed();
