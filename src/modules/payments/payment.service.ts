import { createHmac, timingSafeEqual } from 'crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env';
import { AppError, ConflictError, isDuplicateKey, NotFoundError, ValidationError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { OrderStatus, PaymentStatus } from '../../shared/types';
import { Order } from '../orders/order.model';
import { trackingHub } from '../tracking/tracking.hub';
import { PaymentEvent } from './payment-event.model';

const eventSchema = z.object({
  id: z.string().min(1).max(255),
  type: z.string(),
  data: z.object({ order_id: z.string(), amount: z.number().int().positive() }),
});

const digest = (timestamp: string | number, rawBody: Buffer | string) =>
  createHmac('sha256', env.PAYMENT_WEBHOOK_SECRET).update(`${timestamp}.`).update(rawBody).digest();

/** Builds the header a payment provider would send. */
export function signPayment(rawBody: string): string {
  const timestamp = Math.floor(Date.now() / 1000);
  return `t=${timestamp},v1=${digest(timestamp, rawBody).toString('hex')}`;
}

/** Checks "t=<unix seconds>,v1=<hex HMAC-SHA256 of `<t>.<raw body>`>" and returns t. */
export function verifySignature(rawBody: Buffer, header: string | undefined): number {
  const match = /^t=(\d{1,12}),\s*v1=([0-9a-f]{64})$/i.exec(header ?? '');
  if (!match) {
    throw new AppError('X-Signature is missing or malformed', 400, 'MALFORMED_SIGNATURE');
  }
  
  const [, timestamp, supplied] = match;
  if (!timingSafeEqual(digest(timestamp, rawBody), Buffer.from(supplied, 'hex'))) {
    throw new AppError('Signature does not match', 401, 'INVALID_SIGNATURE');
  }
  
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > env.PAYMENT_WEBHOOK_TOLERANCE_SECONDS) {
    throw new AppError('Signature timestamp is outside the tolerance', 401, 'STALE_SIGNATURE');
  }
  return Number(timestamp);
}

function parseEvent(rawBody: Buffer) {
  try {
    return eventSchema.parse(JSON.parse(rawBody.toString('utf8')));
  } catch {
    throw new ValidationError('Webhook body must contain id, type, data.order_id and data.amount in whole paise');
  }
}

export class PaymentService {
  /** Records the event and accepts the order in one transaction, so neither happens alone. */
  async handleWebhook(rawBody: Buffer, signature: string | undefined): Promise<string> {
    const signedAt = verifySignature(rawBody, signature);
    const event = parseEvent(rawBody);
    const { order_id: orderId, amount } = event.data;
    
    if (event.type !== 'payment.succeeded') {
      throw new AppError(`Unsupported event type: ${event.type}`, 422, 'UNSUPPORTED_EVENT_TYPE');
    }
    
    try {
      await mongoose.connection.transaction(async (session) => {
        await PaymentEvent.create(
          [
            {
              providerEventId: event.id,
              type: event.type,
              orderId,
              amount,
              signatureTimestamp: new Date(signedAt * 1000),
            },
          ],
          { session }
        );
        
        const order = mongoose.isObjectIdOrHexString(orderId)
          ? await Order.findById(orderId).session(session)
          : null;
        if (!order) {
          throw new NotFoundError('Order');
        }
        if (amount !== order.total) {
          throw new AppError('Amount does not match the order total', 422, 'AMOUNT_MISMATCH');
        }
        if (order.status !== OrderStatus.PLACED) {
          throw new ConflictError(
            `Cannot accept payment for an order that is ${order.status}`,
            'ILLEGAL_TRANSITION'
          );
        }
        
        order.status = OrderStatus.ACCEPTED;
        order.acceptedAt = new Date();
        order.paymentStatus = PaymentStatus.PAID;
        await order.save({ session });
      });
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ConflictError('This payment event was already processed', 'EVENT_REPLAYED');
      }
      throw error;
    }
    
    logger.info('Payment accepted', { orderId, eventId: event.id });
    trackingHub.orderChanged(orderId);
    return orderId;
  }
}

export const paymentService = new PaymentService();
