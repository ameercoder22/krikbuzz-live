import { Router } from 'express';
import { Match, type IMatch } from '../models/Match.js';
import { Ball, type IBall } from '../models/Ball.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { LeaseNotHeldError } from '../services/lease.js';
import { demoSimulator, simulateNextBall } from '../services/simulator.js';
import { serializeBall, serializeMatch } from '../services/realtime/hub.js';

export const matchesRouter = Router();

matchesRouter.get('/', async (_req, res, next) => {
  try {
    const matches = await Match.find().sort({ _id: 1 }).lean<IMatch[]>();
    res.json({
      matches: matches.map(serializeMatch),
    });
  } catch (err) {
    next(err);
  }
});

matchesRouter.get('/:id/balls', async (req, res, next) => {
  try {
    const matchId = req.params.id;
    const match = await Match.findById(matchId).lean<IMatch>();
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const rawSince = req.query.since;
    const parsedSince = rawSince !== undefined ? Number(rawSince) : 0;
    const since = Number.isInteger(parsedSince) && parsedSince >= 0 ? parsedSince : 0;

    const balls = await Ball.find({ matchId, seq: { $gt: since } })
      .sort({ seq: 1 })
      .lean<IBall[]>();

    const serializedBalls = balls.map(serializeBall);

    const hasLeadingGap = balls.length > 0 && balls[0].seq > since + 1;
    const hasEmptyGap = balls.length === 0 && match.seq > since;
    const hasTrailingGap = balls.length > 0 && balls[balls.length - 1].seq < match.seq;

    let hasInternalGap = false;
    let lastInternalGapNextSeq: number | null = null;
    for (let i = 1; i < balls.length; i++) {
      if (balls[i].seq !== balls[i - 1].seq + 1) {
        hasInternalGap = true;
        lastInternalGapNextSeq = balls[i].seq;
      }
    }

    const truncated =
      since < match.oldestRetainedSeq - 1 ||
      hasLeadingGap ||
      hasEmptyGap ||
      hasInternalGap ||
      hasTrailingGap;

    if (truncated) {
      const effectiveOldestRetainedSeq =
        since === 0
          ? balls.length > 0
            ? Math.max(match.oldestRetainedSeq, balls[0].seq)
            : Math.max(match.oldestRetainedSeq, match.seq + 1)
          : match.oldestRetainedSeq;

      let recoveryFromSeq: number;
      if (balls.length === 0 || hasTrailingGap) {
        recoveryFromSeq = Math.max(effectiveOldestRetainedSeq, match.seq + 1);
      } else if (lastInternalGapNextSeq !== null) {
        recoveryFromSeq = Math.max(effectiveOldestRetainedSeq, lastInternalGapNextSeq);
      } else {
        recoveryFromSeq = Math.max(effectiveOldestRetainedSeq, balls[0].seq);
      }

      res.json({
        balls: serializedBalls,
        truncated: true,
        oldestRetainedSeq: effectiveOldestRetainedSeq,
        recoveryFromSeq,
      });
      return;
    }

    res.json({ balls: serializedBalls });
  } catch (err) {
    next(err);
  }
});

matchesRouter.post(
  '/:id/simulate',
  requireAuth,
  requireRole('admin'),
  async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const exists = await Match.exists({ _id: matchId });
      if (!exists) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }

      const lease = matchId === demoSimulator.matchId ? demoSimulator.getActiveLease() : null;
      if (!lease) {
        res.status(409).json({ error: 'This instance does not hold the active simulator lease' });
        return;
      }

      const { ball, match } = await simulateNextBall(matchId, {
        lease: { ownerId: lease.ownerId, fencingToken: lease.fencingToken },
      });
      res.json({
        ball: serializeBall(ball),
        match: serializeMatch(match),
      });
    } catch (err) {
      if (err instanceof LeaseNotHeldError) {
        res.status(409).json({ error: 'This instance does not hold the active simulator lease' });
        return;
      }
      next(err);
    }
  }
);
