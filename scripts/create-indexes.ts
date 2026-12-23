/**
 * Creates every missing index and prints what each collection has. It never drops one. Every
 * process does the same at startup, so this is for preparing or checking a database by hand.
 * A unique index fails here, without changing data, if existing records already break it.
 */
import mongoose from 'mongoose';
import '../src/app'; // registers every model
import { connectDatabase } from '../src/config/database';
import { logger } from '../src/shared/logger';

connectDatabase()
  .then(async () => {
    for (const model of Object.values(mongoose.models)) {
      const names = (await model.listIndexes()).map(({ name }) => name);
      console.log(`${model.collection.name}: ${names.join(', ')}`);
    }
    process.exit(0);
  })
  .catch((error) => {
    logger.error('Failed to create indexes:', error);
    process.exit(1);
  });
