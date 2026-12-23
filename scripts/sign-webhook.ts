/**
 * Prints a signed payment webhook as a curl command.
 *   npm run sign-webhook -- <order id> <amount in paise> [base url]
 */
import { randomUUID } from 'crypto';
import { signPayment } from '../src/modules/payments/payment.service';

const [orderId, amount, baseUrl = 'http://localhost:4000'] = process.argv.slice(2);
if (!orderId || !Number.isInteger(Number(amount))) {
  console.error('Usage: npm run sign-webhook -- <order id> <amount in paise> [base url]');
  process.exit(1);
}

const body = JSON.stringify({
  id: `evt-${randomUUID()}`,
  type: 'payment.succeeded',
  data: { order_id: orderId, amount: Number(amount) },
});
console.log(
  `curl -X POST ${baseUrl}/api/payments/webhook -H 'Content-Type: application/json' -H 'X-Signature: ${signPayment(body)}' -d '${body}'`
);
process.exit(0); // importing the service opened connections
