import { env } from '../../config/env';
import { canViewOrder } from '../../middleware/auth';
import { NotFoundError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { JWTPayload } from '../../shared/types';
import { Order } from '../orders/order.model';
import { withinDailyLimit } from './ai-usage.model';
import { askModel } from './ai.provider';
import { Fact, writeAnswer } from './facts';
import { createSupportTools, describeTools, ToolName } from './support.tools';

const ASKS_WHY = /\b(why|late|delay\w*|slow|kyu\w*|der)\b/i;
const ASKS_WHERE = /\b(where|when|eta|how long|arriv\w*|location|track\w*|kahan?|kab)\b/i;

/** What the brief's two questions always need, whatever the AI chooses. */
function required(question: string): { tools: ToolName[]; facts: Fact[] } {
  const [why, where] = [ASKS_WHY.test(question), ASKS_WHERE.test(question)];
  return {
    tools: [
      ...(where ? (['get_order_tracking'] as const) : []),
      ...(why ? (['classify_delay_reason'] as const) : []),
    ],
    facts: [
      ...(where ? (['STATUS', 'RIDER', 'ARRIVAL'] as const) : []),
      ...(why ? (['STATUS', 'DELAY'] as const) : []),
    ],
  };
}

export class SupportService {
  /**
   * The AI looks things up and picks the facts that answer the question. The server writes the
   * sentences. Without a usable AI choice, the server picks the facts as well.
   */
  async ask(user: JWTPayload, orderId: string, question: string) {
    const order = await Order.findById(orderId);
    // The same answer either way, so nobody can find out which order ids exist
    if (!order || !canViewOrder(user, order)) {
      throw new NotFoundError('Order');
    }
    
    const tools = createSupportTools(orderId);
    const called = new Set<ToolName>();
    const needs = required(question);
    let chosen: Fact[] | null = null;
    if (env.SUPPORT_AI_API_KEY && (await withinDailyLimit())) {
      try {
        const picked = await askModel(question, describeTools(tools, (name) => called.add(name)));
        const missing = needs.tools.filter((name) => !called.has(name));
        if (missing.length > 0) throw new Error(`Answered without looking up: ${missing.join(', ')}`);
        chosen = picked.length > 0 || needs.facts.length > 0 ? picked : ['OUT_OF_SCOPE'];
      } catch (error) {
        logger.warn('AI choice not used, answering from recorded data', { error: (error as Error).message });
      }
    }
    
    const recorded = await tools.readAll();
    const source = chosen ? 'ai' : 'recorded_data';
    if (!chosen) {
      chosen = needs.facts.length > 0 ? [] : ['STATUS', 'RIDER', 'ARRIVAL'];
      (['get_order_tracking', 'classify_delay_reason'] as const).forEach((name) => called.add(name));
    }
    const facts = [...new Set([...needs.facts, ...chosen])];
    
    logger.info('Support question answered', {
      orderId,
      source,
      facts,
      toolsCalled: [...called],
      delayReason: recorded.delay.reason,
    });
    return {
      order_id: orderId,
      answer: writeAnswer(facts, recorded),
      source,
      facts,
      tools_called: [...called],
      delay: recorded.delay,
    };
  }
}

export const supportService = new SupportService();
