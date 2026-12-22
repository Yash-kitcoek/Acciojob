import mongoose, { Schema, Document } from 'mongoose';
import { AssignmentStatus } from '../../shared/types';

export interface IAssignment extends Document {
  orderId: string;
  riderId: string;
  status: AssignmentStatus;
  reservedUnits: number;
  assignedAt: Date;
  pickedUpAt?: Date;
  completedAt?: Date;
  cancelledAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const assignmentSchema = new Schema<IAssignment>(
  {
    orderId: { type: String, required: true, unique: true, index: true },
    riderId: { type: String, required: true, index: true },
    status: {
      type: String,
      enum: Object.values(AssignmentStatus),
      default: AssignmentStatus.ASSIGNED,
      index: true,
    },
    reservedUnits: { type: Number, required: true, min: 1 },
    assignedAt: { type: Date, default: Date.now },
    pickedUpAt: { type: Date },
    completedAt: { type: Date },
    cancelledAt: { type: Date },
  },
  {
    timestamps: true,
  }
);

// Critical: unique index prevents duplicate assignments
assignmentSchema.index({ orderId: 1 }, { unique: true });
assignmentSchema.index({ riderId: 1, status: 1 });

export const Assignment = mongoose.model<IAssignment>('Assignment', assignmentSchema);
