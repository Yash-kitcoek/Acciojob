import mongoose, { Schema, Document } from 'mongoose';

export interface IPaymentEvent extends Document {
  providerEventId: string;
  type: string;
  orderId: string;
  amount: number;
  signatureTimestamp: Date;
  processedAt: Date;
}

const paymentEventSchema = new Schema<IPaymentEvent>({
  // Critical: a repeated event id can never be processed twice
  providerEventId: { type: String, required: true, unique: true },
  type: { type: String, required: true },
  orderId: { type: String, required: true, index: true },
  amount: { type: Number, required: true },
  signatureTimestamp: { type: Date, required: true },
  processedAt: { type: Date, default: Date.now },
});

export const PaymentEvent = mongoose.model<IPaymentEvent>('PaymentEvent', paymentEventSchema);
