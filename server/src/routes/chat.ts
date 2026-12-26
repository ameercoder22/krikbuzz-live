import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, type AuthRequest } from '../middleware/auth.js';
import { ChatMessage, type IChatMessage } from '../models/ChatMessage.js';
import { Match } from '../models/Match.js';
import { isMessageAllowed } from '../services/moderation.js';
import { SlidingWindowLimiter } from '../services/rateLimit.js';
import { matchHub } from '../services/realtime/hub.js';

export const CHAT_MAX_LENGTH = 280;
const CHAT_HISTORY_LIMIT = 50;

/** Brief: 5 messages per 10 seconds per fan. */
export const chatLimiter = new SlidingWindowLimiter(5, 10_000);

const chatSchema = z.object({ text: z.string().trim().min(1).max(CHAT_MAX_LENGTH) });

function serializeChatMessage(m: Pick<IChatMessage, 'matchId' | 'userName' | 'text' | 'createdAt'> & {
  _id: unknown;
  userId: unknown;
}) {
  return {
    type: 'chat' as const,
    matchId: m.matchId,
    id: String(m._id),
    userId: String(m.userId),
    userName: m.userName,
    text: m.text,
    createdAt: m.createdAt.toISOString(),
  };
}

export const chatRouter = Router();

chatRouter.get('/:id/chat', async (req, res, next) => {
  try {
    const matchId = req.params.id;
    if (!(await Match.exists({ _id: matchId }))) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const latest = await ChatMessage.find({ matchId })
      .sort({ createdAt: -1, _id: -1 })
      .limit(CHAT_HISTORY_LIMIT)
      .lean<IChatMessage[]>();
    res.json({ messages: latest.reverse().map(serializeChatMessage) });
  } catch (err) {
    next(err);
  }
});

// Order matters: login, valid text, rate limit, moderation, save, broadcast.
chatRouter.post('/:id/chat', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const user = req.user!;
    const matchId = String(req.params.id);
    if (!(await Match.exists({ _id: matchId }))) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: `Message must be 1 to ${CHAT_MAX_LENGTH} characters` });
      return;
    }

    const waitMs = chatLimiter.take(`${matchId}:${user.id}`);
    if (waitMs > 0) {
      const seconds = Math.ceil(waitMs / 1000);
      res
        .status(429)
        .set('Retry-After', String(seconds))
        .json({ error: `You can send 5 messages every 10 seconds. Try again in ${seconds}s.` });
      return;
    }

    if (!(await isMessageAllowed(parsed.data.text))) {
      res.status(422).json({ error: 'Message blocked by moderation. Please keep the chat friendly.' });
      return;
    }

    const saved = await ChatMessage.create({
      matchId,
      userId: user.id,
      userName: user.name,
      text: parsed.data.text,
    });
    const message = serializeChatMessage(saved);
    matchHub.broadcast(matchId, message);
    res.status(201).json({ message });
  } catch (err) {
    next(err);
  }
});
