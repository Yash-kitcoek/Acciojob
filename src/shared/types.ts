export enum OrderStatus {
  CREATED = 'CREATED',
  PREPARING = 'PREPARING',
  READY_FOR_DISPATCH = 'READY_FOR_DISPATCH',
  ASSIGNED = 'ASSIGNED',
  PICKED_UP = 'PICKED_UP',
  DELIVERED = 'DELIVERED',
  CANCELLED = 'CANCELLED',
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
