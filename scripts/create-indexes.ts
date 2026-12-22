import mongoose from 'mongoose';
import { Rider } from '../src/modules/riders/rider.model';
import { Order } from '../src/modules/orders/order.model';
import { Assignment } from '../src/modules/dispatch/assignment.model';
import { OutboxEvent } from '../src/events/outbox.model';
import { logger } from '../src/shared/logger';
import '../src/config/env';

async function createIndexes() {
  try {
    const mongoUri = process.env.MONGODB_URI;
    if (!mongoUri) {
      throw new Error('MONGODB_URI not set');
    }
    
    await mongoose.connect(mongoUri);
    logger.info('Connected to MongoDB');
    
    // Ensure all indexes exist
    await Promise.all([
      Rider.createIndexes(),
      Order.createIndexes(),
      Assignment.createIndexes(),
      OutboxEvent.createIndexes(),
    ]);
    
    logger.info('✅ All indexes created successfully');
    
    // List indexes for verification
    const riderIndexes = await Rider.listIndexes();
    const assignmentIndexes = await Assignment.listIndexes();
    
    logger.info('Rider indexes:', riderIndexes.map((i: any) => i.name));
    logger.info('Assignment indexes:', assignmentIndexes.map((i: any) => i.name));
    
    await mongoose.disconnect();
    process.exit(0);
  } catch (error) {
    logger.error('Failed to create indexes:', error);
    process.exit(1);
  }
}

createIndexes();
