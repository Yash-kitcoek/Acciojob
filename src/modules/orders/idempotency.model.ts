import mongoose, { Schema, Document } from 'mongoose';

export interface IIdempotencyRecord extends Document {
  customerId: string;
  key: string;
  requestHash: string;
  orderId: string;
  createdAt: Date;
}

const idempotencyRecordSchema = new Schema<IIdempotencyRecord>({
  customerId: { type: String, required: true },
  key: { type: String, required: true },
  requestHash: { type: String, required: true },
  orderId: { type: String, required: true },
  createdAt: { type: Date, default: Date.now, expires: '24h' },
});

// Critical: two concurrent requests with one key can never both create an order
idempotencyRecordSchema.index({ customerId: 1, key: 1 }, { unique: true });

export const IdempotencyRecord = mongoose.model<IIdempotencyRecord>(
  'IdempotencyRecord',
  idempotencyRecordSchema
);
