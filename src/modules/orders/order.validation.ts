import { z } from 'zod';
import { OrderStatus } from '../../shared/types';

export const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const latLng = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export const createOrderSchema = z.object({
  headers: z.object({
    'idempotency-key': z
      .string({ error: 'Idempotency-Key header is required' })
      .trim()
      .min(1, 'Idempotency-Key header is required')
      .max(255),
  }),
  body: z.object({
    restaurant_id: objectId,
    items: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(200),
          quantity: z.number().int().min(1).max(100),
          price: z.number().int().min(1).max(10_000_000), // paise
        })
      )
      .min(1)
      .max(50),
    delivery_location: latLng,
  }),
});

export const orderIdSchema = z.object({ params: z.object({ id: objectId }) });

export const updateStatusSchema = orderIdSchema.extend({
  body: z.object({ status: z.nativeEnum(OrderStatus) }),
});
