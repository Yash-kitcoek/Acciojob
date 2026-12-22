import mongoose, { Schema, Document } from 'mongoose';
import { GeoPoint } from '../../shared/types';

export interface IRider extends Document {
  id: string;
  name: string;
  phoneNumber: string;
  passwordHash: string;
  isOnline: boolean;
  location: GeoPoint;
  lastPingAt: Date;
  totalCapacityUnits: number;
  availableCapacityUnits: number;
  createdAt: Date;
  updatedAt: Date;
}

const riderSchema = new Schema<IRider>(
  {
    name: { type: String, required: true },
    phoneNumber: { type: String, required: true, unique: true },
    passwordHash: { type: String, required: true },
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
