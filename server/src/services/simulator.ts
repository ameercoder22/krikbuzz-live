import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { Match, type IMatch } from '../models/Match.js';
import { Ball, type IBall } from '../models/Ball.js';
import { Prediction } from '../models/Prediction.js';
import { withMatchLock } from './lock.js';
import {
  applyDelivery,
  computePredictionPoints,
  createFreshCycleState,
  generateRandomDelivery,
  type DeliveryInput,
} from './scoring.js';
import { matchHub, serializeBall, serializeMatch, type MatchHub } from './realtime/hub.js';

const MAX_TX_RETRIES = 3;

function isTransientTxError(err: unknown): boolean {
  const e = err as { code?: number; errorLabels?: string[] };
  if (e?.code === 112) return true; // WriteConflict
  if (Array.isArray(e?.errorLabels)) {
    return (
      e.errorLabels.includes('TransientTransactionError') ||
      e.errorLabels.includes('UnknownTransactionCommitResult')
    );
  }
  return false;
}

/**
 * Reconciles Match state against active-cycle balls without acquiring the mutex.
 * Must only be called when already holding withMatchLock(matchId).
 */
export async function reconcileInsideLock(
  matchId: string,
  maxOvers = env.INNINGS_MAX_OVERS
): Promise<boolean> {
  const match = await Match.findById(matchId);
  if (!match) return false;

  const latestBall = await Ball.findOne({
    matchId,
    cycle: { $gte: match.cycle },
  })
    .sort({ seq: -1 })
    .lean<IBall>();

  if (!latestBall || latestBall.seq <= match.seq) {
    return false;
  }

  const cycleBalls = await Ball.find({
    matchId,
    cycle: latestBall.cycle,
  })
    .sort({ seq: 1 })
    .lean<IBall[]>();

  let state = createFreshCycleState(match, latestBall.cycle);

  for (const ball of cycleBalls) {
    state.seq = ball.seq - 1;
    const applied = applyDelivery(
      state,
      {
        batterRuns: ball.batterRuns,
        extraRuns: ball.extraRuns,
        extraType: ball.extraType,
        wicket: ball.wicket,
        wicketKind: ball.wicketKind,
      },
      maxOvers
    );
    state = applied.nextState;
    state.seq = ball.seq;
  }

  await Match.updateOne(
    { _id: matchId },
    {
      $set: {
        status: state.status,
        seq: latestBall.seq,
        cycle: state.cycle,
        innings: state.innings,
        over: state.over,
        legalBallsInOver: state.legalBallsInOver,
        currentOverRuns: state.currentOverRuns,
        battingTeam: state.battingTeam,
        bowlingTeam: state.bowlingTeam,
        innings1: state.innings1,
        innings2: state.innings2,
        striker: state.striker,
        nonStriker: state.nonStriker,
        bowler: state.bowler,
        batterStats: state.batterStats,
        bowlerStats: state.bowlerStats,
        target: state.target,
      },
    }
  );

  return true;
}

/**
 * Startup reconciliation: acquires the per-match lock and repairs Match if behind Ball.
 */
export async function reconcileMatchState(
  matchId: string,
  maxOvers = env.INNINGS_MAX_OVERS
): Promise<boolean> {
  return withMatchLock(matchId, () => reconcileInsideLock(matchId, maxOvers));
}

export interface SimulateBallOptions {
  delivery?: DeliveryInput;
  maxOvers?: number;
  hub?: MatchHub;
  maxRetries?: number;
  injectAfterBallInsert?: () => Promise<void>;
}

/**
 * Executes a single ball-delivery transaction + post-commit broadcast.
 * Callers should normally use simulateNextBall (which holds withMatchLock).
 */
export async function executeBallTransaction(
  matchId: string,
  options: SimulateBallOptions = {}
): Promise<{ ball: IBall; match: IMatch }> {
  const maxOvers = options.maxOvers ?? env.INNINGS_MAX_OVERS;
  const hub = options.hub ?? matchHub;
  const maxRetries = options.maxRetries ?? MAX_TX_RETRIES;

  let attempt = 0;
  let savedBall = null as IBall | null;
  let updatedMatch = null as IMatch | null;
  let overEndedCycle = null as number | null;

  while (attempt <= maxRetries) {
    attempt += 1;
    const session = await mongoose.startSession();
    try {
      session.startTransaction();

      const match = await Match.findById(matchId).session(session);
      if (!match) {
        throw new Error(`Match ${matchId} not found`);
      }

      const delivery = options.delivery ?? generateRandomDelivery();
      const applied = applyDelivery(match, delivery, maxOvers);

      const [createdBall] = await Ball.create(
        [
          {
            ...applied.ballRecord,
            commentary: null,
            timestamp: new Date(),
          },
        ],
        { session }
      );

      if (options.injectAfterBallInsert) {
        await options.injectAfterBallInsert();
      }

      const nextMatch = await Match.findOneAndUpdate(
        { _id: matchId, seq: match.seq },
        { $set: applied.nextState },
        { session, new: true }
      );

      if (!nextMatch) {
        throw new Error(`Concurrent sequence conflict on match ${matchId}`);
      }

      if (applied.overEndedForPredictions) {
        const { cycle, innings, over, totalRuns } = applied.overEndedForPredictions;
        const unscored = await Prediction.find({
          matchId,
          cycle,
          innings,
          over,
          scored: false,
        }).session(session);

        for (const pred of unscored) {
          const points = computePredictionPoints(pred.bucket, totalRuns);
          await Prediction.updateOne(
            { _id: pred._id, scored: false },
            { $set: { points, scored: true } },
            { session }
          );
        }
        overEndedCycle = cycle;
      }

      if (applied.inningsEndedForVoid) {
        const { cycle, innings, endedOver } = applied.inningsEndedForVoid;
        await Prediction.updateMany(
          {
            matchId,
            cycle,
            innings,
            over: { $gt: endedOver },
            scored: false,
          },
          {
            $set: { void: true, scored: true, points: 0 },
          },
          { session }
        );
      }

      await session.commitTransaction();
      savedBall = createdBall;
      updatedMatch = nextMatch;
      break;
    } catch (err) {
      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      if (isTransientTxError(err) && attempt <= maxRetries) {
        await new Promise((r) => setTimeout(r, 20 * attempt));
        continue;
      }
      await reconcileInsideLock(matchId, maxOvers);
      throw err;
    } finally {
      await session.endSession();
    }
  }

  if (!savedBall || !updatedMatch) {
    throw new Error(`Failed to simulate ball for match ${matchId}`);
  }

  // Broadcast only after transaction commit
  hub.broadcast(matchId, serializeBall(savedBall));
  hub.broadcast(matchId, {
    type: 'score',
    matchId,
    seq: updatedMatch.seq,
    match: serializeMatch(updatedMatch),
  });

  if (overEndedCycle !== null) {
    const entries = await computeCycleLeaderboard(matchId, overEndedCycle);
    hub.broadcast(matchId, {
      type: 'leaderboard',
      matchId,
      cycle: overEndedCycle,
      entries,
    });
  }

  return { ball: savedBall, match: updatedMatch };
}

export async function simulateNextBall(
  matchId: string,
  options: SimulateBallOptions = {}
): Promise<{ ball: IBall; match: IMatch }> {
  return withMatchLock(matchId, () => executeBallTransaction(matchId, options));
}

export async function computeCycleLeaderboard(
  matchId: string,
  cycle: number
): Promise<Array<{ userId: string; name: string; points: number }>> {
  const rows = await Prediction.aggregate<{
    _id: mongoose.Types.ObjectId;
    points: number;
    user: { name: string };
  }>([
    { $match: { matchId, cycle, scored: true, void: false } },
    { $group: { _id: '$userId', points: { $sum: { $ifNull: ['$points', 0] } } } },
    { $sort: { points: -1, _id: 1 } },
    { $limit: 50 },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        as: 'user',
      },
    },
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
  ]);

  return rows.map((r) => ({
    userId: String(r._id),
    name: r.user?.name ?? 'Fan',
    points: r.points,
  }));
}

export async function pruneOldBalls(
  matchId: string,
  retentionHours = env.BALL_RETENTION_HOURS
): Promise<{ deletedCount: number; oldestRetainedSeq: number }> {
  return withMatchLock(matchId, async () => {
    const session = await mongoose.startSession();
    try {
      let result = { deletedCount: 0, oldestRetainedSeq: 1 };

      await session.withTransaction(async () => {
        const match = await Match.findById(matchId).session(session);
        if (!match) {
          throw new Error(`Match ${matchId} not found`);
        }

        const cutoff = new Date(Date.now() - retentionHours * 3600 * 1000);
        const del = await Ball.deleteMany(
          {
            matchId,
            cycle: { $lt: match.cycle },
            timestamp: { $lt: cutoff },
          },
          { session }
        );

        const oldest = await Ball.findOne({ matchId })
          .sort({ seq: 1 })
          .select({ seq: 1 })
          .session(session)
          .lean<{ seq: number }>();

        const oldestRetainedSeq = oldest ? oldest.seq : match.seq + 1;
        await Match.updateOne(
          { _id: matchId },
          { $set: { oldestRetainedSeq } },
          { session }
        );

        result = {
          deletedCount: del.deletedCount ?? 0,
          oldestRetainedSeq,
        };
      });

      return result;
    } finally {
      await session.endSession();
    }
  });
}

let simulatorTimer: NodeJS.Timeout | null = null;
let retentionTimer: NodeJS.Timeout | null = null;
let simulatorRunning = false;

export function startDemoSimulator(matchId = 'demo'): void {
  if (env.NODE_ENV === 'test' || process.env.VITEST) {
    return;
  }
  if (simulatorRunning) return;
  simulatorRunning = true;

  const scheduleNextBall = () => {
    if (!simulatorRunning) return;
    simulatorTimer = setTimeout(async () => {
      try {
        await simulateNextBall(matchId);
      } catch (err) {
        console.error('Simulator tick error:', err);
      } finally {
        scheduleNextBall();
      }
    }, env.BALL_INTERVAL_MS);
  };

  const scheduleNextPrune = () => {
    if (!simulatorRunning) return;
    retentionTimer = setTimeout(async () => {
      try {
        await pruneOldBalls(matchId);
      } catch (err) {
        console.error('Retention prune error:', err);
      } finally {
        scheduleNextPrune();
      }
    }, 60_000);
  };

  scheduleNextBall();
  scheduleNextPrune();
}

export function stopDemoSimulator(): void {
  simulatorRunning = false;
  if (simulatorTimer) {
    clearTimeout(simulatorTimer);
    simulatorTimer = null;
  }
  if (retentionTimer) {
    clearTimeout(retentionTimer);
    retentionTimer = null;
  }
}
