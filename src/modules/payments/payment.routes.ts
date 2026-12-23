import express, { Router } from 'express';
import { paymentService } from './payment.service';

const router = Router();

// The signature covers the exact bytes sent, so this route must see them before any JSON parsing.
// Compressed bodies are refused, because unpacking would change the bytes.
router.post(
  '/webhook',
  express.raw({ type: () => true, limit: '100kb', inflate: false }),
  async (req, res, next) => {
    try {
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const orderId = await paymentService.handleWebhook(rawBody, req.get('X-Signature'));
      res.json({ received: true, order_id: orderId, status: 'ACCEPTED' });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
