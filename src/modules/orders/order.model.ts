import mongoose, { Schema, Document } from 'mongoose';
import { OrderStatus, GeoPoint } from '../../shared/types';

export interface IOrder extends Document {
  customerId: string;
  restaurantLocation: GeoPoint;
  deliveryLocation: GeoPoint;
  capacityUnits: number;
  status: OrderStatus;
  assignedRiderId?: string;
  createdAt: Date;
  updatedAt: Date;
}

const orderSchema = new Schema<IOrder>(
  {
    customerId: { type: String, required: true, index: true },
    restaurantLocation: {
      type: {
        type: String,
        enum: ['Point'],
        required: true,
      },
      coordinates: {
        type: [Number],
        required: true,
      },
    },
    deliveryLocation: {
      type: {
        type: String,
        enum: ['Point'],
        required: true,
      },
      coordinates: {
        type: [Number],
        required: true,
      },
    },
    capacityUnits: { type: Number, required: true, min: 1 },
    status: {
      type: String,
      enum: Object.values(OrderStatus),
      default: OrderStatus.CREATED,
      index: true,
    },
    assignedRiderId: { type: String, index: true },
  },
  {
    timestamps: true,
  }
);

// Indexes
orderSchema.index({ status: 1, createdAt: 1 });
orderSchema.index({ assignedRiderId: 1, status: 1 });

export const Order = mongoose.model<IOrder>('Order', orderSchema);
