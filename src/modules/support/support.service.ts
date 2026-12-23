import { env } from '../../config/env';
import { canViewOrder } from '../../middleware/auth';
import { NotFoundError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { JWTPayload, OrderStatus } from '../../shared/types';
import { Order } from '../orders/order.model';
import { findUnsupportedClaim } from './claims';
import { askModel } from './ai.provider';
import { DelayReason } from './delay';
import { createSupportTools, describeTools } from './support.tools';

// shortcut: counted per process and reset by a restart, use Redis when running several API processes
const usage = { day: '', count: 0 };

/** Test tokens are public on the demo site, so a daily limit bounds what strangers can spend. */
function withinDailyLimit(): boolean {
  const day = new Date().toISOString().slice(0, 10);
  if (usage.day !== day) Object.assign(usage, { day, count: 0 });
  return usage.count++ < env.SUPPORT_AI_DAILY_LIMIT;
}

const STATUS_TEXT: Record<string, string> = {
  PLACED: 'Your order is placed and waiting for payment.',
  ACCEPTED: 'The restaurant has your order and is preparing it.',
  READY: 'Your food is ready and we are looking for a rider.',
  PICKED_UP: 'Your order has been picked up and is on its way.',
  DELIVERED: 'Your order has been delivered.',
  CANCELLED: 'Your order was cancelled.',
};

const DELAY_TEXT: Partial<Record<DelayReason, string>> = {
  RESTAURANT_PREPARATION_DELAY: 'It is late because the restaurant is taking longer than usual to prepare it.',
  RIDER_SEARCH_DELAY: 'It is late because no rider nearby is free to take it yet.',
  RIDER_OFFER_EXPIRED: 'It is late because a rider did not accept it in time, so we are asking the next one.',
  AWAITING_PAYMENT: 'It will not start until the payment succeeds.',
};

const ASKS_WHY = /\b(why|late|delay\w*|slow|kyu\w*|der)\b/i;
const ASKS_WHERE = /\b(where|when|eta|how long|arriv\w*|location|track\w*|kahan?|kab)\b/i;

/** The lookups an answer must rest on. The server checks this, whatever the model claims. */
function requiredTools(question: string): string[] {
  return [
    ...(ASKS_WHY.test(question) ? ['classify_delay_reason'] : []),
    ...(ASKS_WHERE.test(question) ? ['get_order_tracking'] : []),
  ];
}

/** Collects every number of minutes in what the tools returned. */
function minutesIn(results: object[]): number[] {
  const text = JSON.stringify(results);
  return [...text.matchAll(/"eta_minutes":(\d+)|(\d+) minutes/g)].map(([, a, b]) => Number(a ?? b));
}

export class SupportService {
  async ask(user: JWTPayload, orderId: string, question: string) {
    const order = await Order.findById(orderId);
    // The same answer either way, so nobody can find out which order ids exist
    if (!order || !canViewOrder(user, order)) {
      throw new NotFoundError('Order');
    }
    
    const tools = createSupportTools(orderId);
    const called = new Set<string>();
    const results: object[] = [];
    const recorded = describeTools(tools).map((tool) => ({
      ...tool,
      run: async () => {
        const result = await tool.run();
        called.add(tool.name);
        results.push(result);
        return result;
      },
    }));
    
    let answer: string | null = null;
    if (env.SUPPORT_AI_API_KEY && withinDailyLimit()) {
      try {
        const reply = await askModel(question, recorded);
        const missing = requiredTools(question).filter((name) => !called.has(name));
        if (called.size === 0 || missing.length > 0) {
          throw new Error(`Answered without looking up: ${missing.join(', ') || 'anything'}`);
        }
        const { status, rider } = await tools.getOrderTracking();
        const unsupported = findUnsupportedClaim(reply, {
          status: status as OrderStatus,
          hasRider: Boolean(rider),
          minutes: minutesIn(results),
        });
        if (unsupported) throw new Error(`Unsupported claim about: ${unsupported}`);
        answer = reply;
      } catch (error) {
        logger.warn('AI answer not used, falling back to recorded data', { error: (error as Error).message });
      }
    }
    
    const source = answer ? 'ai' : 'recorded_data';
    if (!answer) {
      answer = await this.summarise(question, tools);
      ['get_order_tracking', 'classify_delay_reason'].forEach((name) => called.add(name));
    }
    const delay = await tools.classifyDelayReason();
    
    logger.info('Support question answered', {
      orderId,
      source,
      toolsCalled: [...called],
      delayReason: delay.reason,
    });
    return {
      order_id: orderId,
      answer,
      source,
      tools_called: [...called],
      delay,
    };
  }
  
  /** Used without an AI provider, or when it fails: fixed sentences filled from the same tools. */
  private async summarise(question: string, tools: ReturnType<typeof createSupportTools>) {
    const [tracking, delay] = await Promise.all([
      tools.getOrderTracking(),
      tools.classifyDelayReason(),
    ]);
    
    const { rider, eta_minutes: eta } = tracking;
    const sentences = [
      rider && tracking.status === 'READY'
        ? 'A rider has accepted your order and is going to the restaurant.'
        : STATUS_TEXT[tracking.status],
    ];
    if (rider?.is_stale) {
      const minutes = Math.round((Date.now() - rider.recorded_at.getTime()) / 60000);
      sentences.push(
        `We do not have a current rider location; the last update was ${minutes} minutes ago.`
      );
    } else if (eta) {
      sentences.push(`Estimated arrival is about ${eta} minutes. This is approximate.`);
    }
    
    if (DELAY_TEXT[delay.reason]) {
      sentences.push(DELAY_TEXT[delay.reason]!);
    } else if (ASKS_WHY.test(question) && delay.reason !== 'ORDER_CLOSED') {
      sentences.push('We have no recorded cause for a delay.');
    }
    return sentences.join(' ');
  }
}

export const supportService = new SupportService();
