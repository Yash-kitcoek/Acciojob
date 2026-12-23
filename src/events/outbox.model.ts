import mongoose, { Schema, Document } from 'mongoose';
import { OutboxEventStatus, EventType } from '../shared/types';

export interface IOutboxEvent extends Document {
  id: string;
  aggregateId: string;
  eventType: EventType;
  payload: { orderId: string };
  status: OutboxEventStatus;
  attempts: number;
  createdAt: Date;
  publishedAt?: Date;
  failedAt?: Date;
  error?: string;
}

const outboxEventSchema = new Schema<IOutboxEvent>(
  {
    aggregateId: { type: String, required: true, index: true },
    eventType: {
      type: String,
      enum: Object.values(EventType),
      required: true,
    },
    payload: { type: Schema.Types.Mixed, required: true },
    status: {
      type: String,
      enum: Object.values(OutboxEventStatus),
      default: OutboxEventStatus.PENDING,
      index: true,
    },
    attempts: { type: Number, default: 0 },
    publishedAt: { type: Date },
    failedAt: { type: Date },
    error: { type: String },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

// Index for publisher to find pending events
outboxEventSchema.index({ status: 1, createdAt: 1 });

export const OutboxEvent = mongoose.model<IOutboxEvent>('OutboxEvent', outboxEventSchema);
