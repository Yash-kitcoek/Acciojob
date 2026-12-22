import { z } from 'zod';

const geoPointSchema = z.object({
  type: z.literal('Point'),
  coordinates: z.tuple([
    z.number().min(-180).max(180), // longitude
    z.number().min(-90).max(90),    // latitude
  ]),
});

export const createOrderSchema = z.object({
  body: z.object({
    restaurantLocation: geoPointSchema,
    deliveryLocation: geoPointSchema,
    capacityUnits: z.number().int().min(1).max(10),
  }),
});

export const orderIdSchema = z.object({
  params: z.object({
    orderId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid order ID'),
  }),
});
