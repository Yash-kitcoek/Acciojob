import { z } from 'zod';
import { latLng, objectId } from '../orders/order.validation';

export const riderIdSchema = z.object({ params: z.object({ id: objectId }) });

export const offerSchema = z.object({ params: z.object({ id: objectId, offerId: objectId }) });

export const locationPingSchema = riderIdSchema.extend({
  body: latLng.extend({
    // ISO 8601, or Unix time in seconds or milliseconds; the server time is used when absent
    timestamp: z
      .union([
        z.string().datetime({ offset: true }),
        z.number().positive().max(8.64e15).transform((t) => (t < 1e11 ? t * 1000 : t)),
      ])
      .optional(),
  }),
});

export const availabilitySchema = z.object({
  body: z.object({
    isOnline: z.boolean(),
  }),
});
