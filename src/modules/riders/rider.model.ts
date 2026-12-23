import mongoose, { Schema, Document } from 'mongoose';
import { env } from '../../config/env';
import { GeoPoint } from '../../shared/types';

/** A rider whose last position is from this moment, 60 seconds ago, or earlier is offline. */
export const onlineCutoff = () => new Date(Date.now() - env.LOCATION_TTL_SECONDS * 1000);

export const isFresh = (rider: Pick<IRider, 'lastPingAt'>) =>
  rider.lastPingAt !== undefined && rider.lastPingAt > onlineCutoff();

export interface IRider extends Document {
  id: string;
  name: string;
  phoneNumber: string;
  isOnline: boolean;
  // Both are missing until the first ping, so a rider without a position never matches a search
  location?: GeoPoint;
  lastPingAt?: Date; // when that position was taken, never later than it arrived; decides who is online
  recordedAt?: Date; // the phone's own time for it, up to 30 s ahead; only puts pings in order
  totalCapacityUnits: number;
  availableCapacityUnits: number;
  createdAt: Date;
  updatedAt: Date;
}

const pointSchema = new Schema<GeoPoint>(
  {
    type: { type: String, enum: ['Point'], required: true },
    coordinates: { type: [Number], required: true },
  },
  { _id: false }
);

const riderSchema = new Schema<IRider>(
  {
    name: { type: String, required: true },
    phoneNumber: { type: String, required: true, unique: true },
    isOnline: { type: Boolean, default: false, index: true },
    location: { type: pointSchema },
    lastPingAt: { type: Date, index: true },
    recordedAt: { type: Date },
    totalCapacityUnits: { type: Number, required: true, default: 5, min: 1 },
    availableCapacityUnits: { type: Number, required: true, default: 5, min: 0 },
  },
  {
    timestamps: true,
  }
);

// Geospatial index for nearest neighbor queries
riderSchema.index({ location: '2dsphere' });

// Compound index for eligibility queries
riderSchema.index({ isOnline: 1, lastPingAt: 1, availableCapacityUnits: 1 });

export const Rider = mongoose.model<IRider>('Rider', riderSchema);
