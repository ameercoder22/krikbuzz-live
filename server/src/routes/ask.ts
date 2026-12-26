import { Router, type Request } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env.js';
import { Match, type IMatch } from '../models/Match.js';
import { answerQuestion } from '../services/ai/askMatch.js';
import { SlidingWindowLimiter } from '../services/rateLimit.js';

const ASK_MAX_LENGTH = 200;

export const askLimiter = new SlidingWindowLimiter(10, 60_000);

const askSchema = z.object({ question: z.string().trim().min(1).max(ASK_MAX_LENGTH) });

/**
 * Login is optional here, so the token only picks whose rate limit applies.
 * Render sits behind Cloudflare, which always sets CF-Connecting-IP to the real client address.
 */
function rateLimitKey(req: Request): string {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    try {
      const { sub } = jwt.verify(header.slice('Bearer '.length).trim(), env.JWT_SECRET);
      if (typeof sub === 'string') return `user:${sub}`;
    } catch {
      // Not a valid token: count this caller by address.
    }
  }
  return `ip:${req.header('cf-connecting-ip') ?? req.ip}`;
}

export const askRouter = Router();

askRouter.post('/:id/ask', async (req, res, next) => {
  try {
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: `Question must be 1 to ${ASK_MAX_LENGTH} characters` });
      return;
    }

    const waitMs = askLimiter.take(rateLimitKey(req));
    if (waitMs > 0) {
      const seconds = Math.ceil(waitMs / 1000);
      res
        .status(429)
        .set('Retry-After', String(seconds))
        .json({ error: `You can ask 10 questions a minute. Try again in ${seconds}s.` });
      return;
    }

    const match = await Match.findById(req.params.id).lean<IMatch>();
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    res.json({ answer: await answerQuestion(match, parsed.data.question) });
  } catch (err) {
    next(err);
  }
});
