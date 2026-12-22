export enum OrderStatus {
  PLACED = 'PLACED',
  ACCEPTED = 'ACCEPTED',
  READY = 'READY',
  PICKED_UP = 'PICKED_UP',
  DELIVERED = 'DELIVERED',
  CANCELLED = 'CANCELLED',
}

/** Progress of finding a rider, kept apart from the order's own lifecycle. */
export enum DispatchStatus {
  NOT_QUEUED = 'NOT_QUEUED',
  QUEUED = 'QUEUED',
  ASSIGNED = 'ASSIGNED',
}

export enum PaymentStatus {
  PENDING = 'PENDING',
  PAID = 'PAID',
}

export enum AssignmentStatus {
  RESERVED = 'RESERVED',
  ASSIGNED = 'ASSIGNED',
  PICKED_UP = 'PICKED_UP',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
  FAILED = 'FAILED',
}

export enum OutboxEventStatus {
  PENDING = 'PENDING',
  PUBLISHED = 'PUBLISHED',
  FAILED = 'FAILED',
}

export enum EventType {
  ORDER_READY = 'ORDER_READY',
  ORDER_ASSIGNED = 'ORDER_ASSIGNED',
  RIDER_LOCATION_UPDATED = 'RIDER_LOCATION_UPDATED',
}

export interface GeoPoint {
  type: 'Point';
  coordinates: [number, number]; // [longitude, latitude]
}

export interface JWTPayload {
  userId: string;
  role: 'customer' | 'rider' | 'restaurant' | 'admin';
  iat?: number;
  exp?: number;
  iss?: string;
  aud?: string;
}
