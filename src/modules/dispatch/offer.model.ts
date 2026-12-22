import mongoose, { Schema, Document } from 'mongoose';
import { OfferStatus } from '../../shared/types';

export interface IOffer extends Document {
  id: string;
  orderId: string;
  riderId: string;
  status: OfferStatus;
  reservedUnits: number;
  expiresAt: Date;
  respondedAt?: Date;
  createdAt: Date;
}

const offerSchema = new Schema<IOffer>(
  {
    orderId: { type: String, required: true },
    riderId: { type: String, required: true },
    status: { type: String, enum: Object.values(OfferStatus), default: OfferStatus.PENDING },
    reservedUnits: { type: Number, required: true, min: 1 },
    expiresAt: { type: Date, required: true },
    respondedAt: { type: Date },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// Critical: an order can never have two live offers, whatever the workers do
offerSchema.index(
  { orderId: 1 },
  { unique: true, partialFilterExpression: { status: OfferStatus.PENDING }, name: 'one_pending_offer' }
);
offerSchema.index({ orderId: 1, riderId: 1 }); // riders who already had their turn
offerSchema.index({ riderId: 1, status: 1, expiresAt: 1 }); // a rider's open offers
offerSchema.index({ status: 1, expiresAt: 1 }); // expiry sweep

export const Offer = mongoose.model<IOffer>('Offer', offerSchema);
