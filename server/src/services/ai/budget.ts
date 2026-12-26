import { env } from '../../config/env.js';
import { AiUsage } from '../../models/AiUsage.js';

/** Separate purposes have separate daily caps, so commentary can never starve chat moderation. */
export type AiPurpose = 'commentary' | 'qa' | 'moderation';

const KEEP_DAYS = 3;

function dailyCap(purpose: AiPurpose): number {
  switch (purpose) {
    case 'commentary':
      return env.GEMINI_COMMENTARY_DAILY_CAP;
    case 'qa':
      return env.GEMINI_QA_DAILY_CAP;
    case 'moderation':
      return env.GEMINI_MODERATION_DAILY_CAP;
  }
}

/**
 * Atomically takes one call from today's budget. Returns false when the cap is reached.
 *
 * The filter only matches while count < cap. At the cap nothing matches, so the upsert tries to
 * insert the same _id again and MongoDB rejects it as a duplicate: that rejection means "no budget".
 */
export async function takeDailyBudget(
  purpose: AiPurpose,
  now = new Date(),
  cap = dailyCap(purpose)
): Promise<boolean> {
  if (cap <= 0) return false;
  const day = now.toISOString().slice(0, 10);
  const id = `${day}:${purpose}`;
  const expiresAt = new Date(now.getTime() + KEEP_DAYS * 24 * 3600 * 1000);

  // A second try covers two first-of-the-day calls racing to insert the counter.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await AiUsage.updateOne(
        { _id: id, count: { $lt: cap } },
        { $inc: { count: 1 }, $setOnInsert: { expiresAt } },
        { upsert: true }
      );
      return true;
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
    }
  }
  return false;
}
