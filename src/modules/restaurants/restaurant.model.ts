import mongoose, { Schema, Document } from 'mongoose';
import { GeoPoint } from '../../shared/types';

export interface IRestaurant extends Document {
  name: string;
  location: GeoPoint;
}

const restaurantSchema = new Schema<IRestaurant>(
  {
    name: { type: String, required: true },
    location: {
      type: { type: String, enum: ['Point'], required: true },
      coordinates: { type: [Number], required: true },
    },
  },
  { timestamps: true }
);

export const Restaurant = mongoose.model<IRestaurant>('Restaurant', restaurantSchema);
