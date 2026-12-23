import mongoose from 'mongoose';
import { env } from '../../config/env';

/** One small record per day. In the database, so restarts and other processes share the count. */
export const AiUsage = mongoose.model(
  'AiUsage',
  new mongoose.Schema({ _id: String, count: { type: Number, default: 0 } }, { versionKey: false })
);

/** Test tokens are public on the demo site, so a daily limit bounds what strangers can spend. */
export async function withinDailyLimit(): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  const add = () =>
    AiUsage.findOneAndUpdate({ _id: day }, { $inc: { count: 1 } }, { upsert: true, returnDocument: 'after' });
  const { count } = (await add().catch(add))!; // two first questions at once: one insert fails
  return count <= env.SUPPORT_AI_DAILY_LIMIT;
}
