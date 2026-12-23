import mongoose, { Schema, Document } from 'mongoose';

export type DispatchOutcome = 'OFFERED' | 'NO_CANDIDATES' | LostOffer;

/** Why an offer ended without an answer. */
export type LostOffer = 'OFFER_EXPIRED' | 'RIDER_WENT_OFFLINE';

export type CandidateReason =
  | 'NEAREST_ELIGIBLE'
  | 'SAME_ROUTE' // asked first, because they already collect an order for the same route
  | 'BATCH_PREFERRED' // nearer and free, but somebody on the same route was asked instead
  | 'OFFLINE'
  | 'STALE_LOCATION'
  | 'INSUFFICIENT_CAPACITY'
  | 'ALREADY_OFFERED'
  | 'RESERVATION_CONFLICT'
  | LostOffer;

export interface ICandidate {
  riderId: string;
  distanceMeters?: number;
  decision: 'OFFERED' | 'SKIPPED';
  reason: CandidateReason;
}

/** Why a search ended as it did. Distances are kept, positions are not. */
export interface IDispatchAttempt extends Document {
  orderId: string;
  attemptNo: number;
  outcome: DispatchOutcome;
  radiusMeters?: number;
  candidates: ICandidate[];
  waitedMs?: number; // from ready to the order's first offer
  createdAt: Date;
}

const dispatchAttemptSchema = new Schema<IDispatchAttempt>({
  orderId: { type: String, required: true, index: true },
  attemptNo: { type: Number, required: true },
  outcome: { type: String, enum: ['OFFERED', 'NO_CANDIDATES', 'OFFER_EXPIRED', 'RIDER_WENT_OFFLINE'], required: true },
  radiusMeters: { type: Number },
  candidates: [
    { _id: false, riderId: String, distanceMeters: Number, decision: String, reason: String },
  ],
  waitedMs: { type: Number },
  createdAt: { type: Date, default: Date.now, expires: '7d' },
});

export const DispatchAttempt = mongoose.model<IDispatchAttempt>(
  'DispatchAttempt',
  dispatchAttemptSchema
);
