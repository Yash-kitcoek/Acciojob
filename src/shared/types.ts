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
  OFFER_PENDING = 'OFFER_PENDING',
  NO_RIDER_AVAILABLE = 'NO_RIDER_AVAILABLE',
  ASSIGNED = 'ASSIGNED',
}

export enum OfferStatus {
  PENDING = 'PENDING',
  ACCEPTED = 'ACCEPTED',
  EXPIRED = 'EXPIRED',
  CANCELLED = 'CANCELLED',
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
  OFFER_EXPIRED = 'OFFER_EXPIRED',
  RIDER_WENT_OFFLINE = 'RIDER_WENT_OFFLINE',
  SEARCH_REQUESTED = 'SEARCH_REQUESTED',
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
