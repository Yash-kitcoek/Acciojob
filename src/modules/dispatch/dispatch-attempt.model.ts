import mongoose, { Schema, Document } from 'mongoose';

export interface IDispatchAttempt extends Document {
  orderId: string;
  attemptNo: number;
  reason: string;
  candidateCount: number;
  selectedRiderId?: string;
  success: boolean;
  error?: string;
  createdAt: Date;
}

const dispatchAttemptSchema = new Schema<IDispatchAttempt>(
  {
    orderId: { type: String, required: true, index: true },
    attemptNo: { type: Number, required: true },
    reason: { type: String, required: true },
    candidateCount: { type: Number, default: 0 },
    selectedRiderId: { type: String },
    success: { type: Boolean, default: false },
    error: { type: String },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

dispatchAttemptSchema.index({ orderId: 1, attemptNo: 1 });

export const DispatchAttempt = mongoose.model<IDispatchAttempt>(
  'DispatchAttempt',
  dispatchAttemptSchema
);
