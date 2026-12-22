import mongoose, { Schema, Document } from 'mongoose';
import { DispatchStatus, GeoPoint, OrderStatus, PaymentStatus } from '../../shared/types';

export interface IOrderItem {
  name: string;
  quantity: number;
  price: number;
}

export interface IOrder extends Document {
  id: string;
  customerId: string;
  restaurantId: string;
  items: IOrderItem[];
  total: number; // integer paise
  paymentStatus: PaymentStatus;
  restaurantLocation: GeoPoint;
  deliveryLocation: GeoPoint;
  capacityUnits: number;
  status: OrderStatus;
  dispatchStatus: DispatchStatus;
  assignedRiderId?: string;
  acceptedAt?: Date;
  readyAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const point = {
  type: { type: String, enum: ['Point'], required: true },
  coordinates: { type: [Number], required: true },
};

const orderSchema = new Schema<IOrder>(
  {
    customerId: { type: String, required: true, index: true },
    restaurantId: { type: String, required: true, index: true },
    items: [{ _id: false, name: String, quantity: Number, price: Number }],
    total: { type: Number, required: true, min: 1 },
    paymentStatus: {
      type: String,
      enum: Object.values(PaymentStatus),
      default: PaymentStatus.PENDING,
    },
    restaurantLocation: point,
    deliveryLocation: point,
    capacityUnits: { type: Number, default: 1, min: 1 }, // one rider slot per order
    status: { type: String, enum: Object.values(OrderStatus), default: OrderStatus.PLACED },
    dispatchStatus: {
      type: String,
      enum: Object.values(DispatchStatus),
      default: DispatchStatus.NOT_QUEUED,
    },
    assignedRiderId: { type: String },
    acceptedAt: { type: Date },
    readyAt: { type: Date },
  },
  {
    timestamps: true,
  }
);

// Indexes
orderSchema.index({ status: 1, createdAt: 1 });
orderSchema.index({ assignedRiderId: 1, status: 1 });

export const Order = mongoose.model<IOrder>('Order', orderSchema);
