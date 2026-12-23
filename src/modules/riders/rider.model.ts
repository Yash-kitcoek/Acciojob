import mongoose, { Schema, Document } from 'mongoose';
import { env } from '../../config/env';
import { GeoPoint } from '../../shared/types';

/** Riders last heard from at or before this moment, 60 seconds ago, are offline. */
export const onlineCutoff = () => new Date(Date.now() - env.LOCATION_TTL_SECONDS * 1000);

export interface IRider extends Document {
  id: string;
  name: string;
  phoneNumber: string;
  isOnline: boolean;
  location: GeoPoint;
  lastPingAt: Date; // when the server last saved a ping; decides who is online
  recordedAt?: Date; // the phone's own time for that ping; only puts pings in order
  totalCapacityUnits: number;
  availableCapacityUnits: number;
  createdAt: Date;
  updatedAt: Date;
}

const riderSchema = new Schema<IRider>(
  {
    name: { type: String, required: true },
    phoneNumber: { type: String, required: true, unique: true },
    isOnline: { type: Boolean, default: false, index: true },
    location: {
      type: {
        type: String,
        enum: ['Point'],
        default: 'Point',
      },
      coordinates: {
        type: [Number],
        default: [0, 0],
      },
    },
    lastPingAt: { type: Date, default: Date.now, index: true },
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
