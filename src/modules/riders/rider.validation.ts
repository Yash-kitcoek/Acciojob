import { z } from 'zod';

export const locationPingSchema = z.object({
  body: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    recordedAt: z.string().datetime().optional(),
  }),
});

export const availabilitySchema = z.object({
  body: z.object({
    isOnline: z.boolean(),
  }),
});
