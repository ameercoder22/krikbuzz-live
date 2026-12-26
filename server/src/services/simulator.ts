import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { Match, type IMatch } from '../models/Match.js';
import { Ball, type IBall } from '../models/Ball.js';
import { Prediction } from '../models/Prediction.js';
import { SimulationRequest, type ISimulationRequest } from '../models/SimulationRequest.js';
import { SimulatorLease } from '../models/SimulatorLease.js';
import { withMatchLock } from './lock.js';
import {
  acquireLease,
  DEFAULT_LEASE_RENEW_MS,
  DEFAULT_LEASE_TTL_MS,
  LeaseNotHeldError,
  releaseLease,
  renewLease,
  type LeaseInfo,
} from './lease.js';
import {
  applyDelivery,
  computePredictionPoints,
  createFreshCycleState,
  generateRandomDelivery,
  type DeliveryInput,
} from './scoring.js';
import {
  matchHub,
  serializeBall,
  serializeMatch,
  type LeaderboardEntry,
  type MatchHub,
} from './realtime/hub.js';

/** Called once per ball after it is saved and broadcast. Must return at once and never block. */
export type BallCommittedListener = (ball: IBall, match: IMatch) => void;
let ballCommittedListener: BallCommittedListener | null = null;

export function setBallCommittedListener(listener: BallCommittedListener | null): void {
  ballCommittedListener = listener;
}

const MAX_TX_RETRIES = 3;
const MAX_COMMIT_RETRIES = 3;
const MAX_VERIFY_RETRIES = 3;
const activeSimulationRequests = new Map<string, number>();

function simulationRequestKey(matchId: string, requestId: string): string {
  return `${matchId}:${requestId}`;
}

export async function findCommittedSimulationRequest(
  matchId: string,
  requestId: string
): Promise<{ ball: IBall; match: IMatch; requestId: string } | null> {
  const existing = await SimulationRequest.findOne({ matchId, requestId }).lean<ISimulationRequest>();
  if (!existing) {
    return null;
  }

  const [currentMatch, existingBall] = await Promise.all([
    Match.findById(matchId).lean<IMatch>(),
    Ball.findOne({ matchId, seq: existing.ballSeq }).lean<IBall>(),
  ]);

  if (!currentMatch) {
    return null;
  }

  return {
    ball: (existingBall ?? existing.ball) as unknown as IBall,
    match: currentMatch,
    requestId: existing.requestId,
  };
}

export async function getSimulationRequestStatus(
  matchId: string,
  requestId: string
): Promise<
  | { status: 'committed'; requestId: string; ball: IBall; match: IMatch }
  | { status: 'pending' | 'not_found'; requestId: string; match: IMatch }
  | null
> {
  const committed = await findCommittedSimulationRequest(matchId, requestId);
  if (committed) {
    return {
      status: 'committed',
      requestId: committed.requestId,
      ball: committed.ball,
      match: committed.match,
    };
  }

  const match = await Match.findById(matchId).lean<IMatch>();
  if (!match) {
    return null;
  }

  const key = simulationRequestKey(matchId, requestId);
  if ((activeSimulationRequests.get(key) ?? 0) > 0) {
    return {
      status: 'pending',
      requestId,
      match,
    };
  }

  // Re-check after observing zero active requests: the request may have committed and
  // decremented its active counter after the initial receipt lookup returned null.
  const recheckedCommitted = await findCommittedSimulationRequest(matchId, requestId);
  if (recheckedCommitted) {
    return {
      status: 'committed',
      requestId: recheckedCommitted.requestId,
      ball: recheckedCommitted.ball,
      match: recheckedCommitted.match,
    };
  }

  const inFlightAfterRecheck = (activeSimulationRequests.get(key) ?? 0) > 0;
  return {
    status: inFlightAfterRecheck ? 'pending' : 'not_found',
    requestId,
    match,
  };
}

function isTransientTxError(err: unknown): boolean {
  const e = err as { code?: number; errorLabels?: string[] };
  if (e?.code === 112) return true; // WriteConflict
  if (Array.isArray(e?.errorLabels)) {
    return e.errorLabels.includes('TransientTransactionError');
  }
  return false;
}

function isUnknownCommitResult(err: unknown): boolean {
  const e = err as { errorLabels?: string[] };
  return Array.isArray(e?.errorLabels) && e.errorLabels.includes('UnknownTransactionCommitResult');
}

export async function commitTransactionWithRetry(
  session: Pick<mongoose.ClientSession, 'commitTransaction'>,
  maxCommitRetries = MAX_COMMIT_RETRIES
): Promise<void> {
  let attempt = 0;
  while (true) {
    try {
      await session.commitTransaction();
      return;
    } catch (err) {
      attempt += 1;
      if (isUnknownCommitResult(err) && attempt <= maxCommitRetries) {
        await new Promise((r) => setTimeout(r, 20 * attempt));
        continue;
      }
      throw err;
    }
  }
}

export interface ReconcileOptions {
  maxOvers?: number;
  lease?: Pick<LeaseInfo, 'ownerId' | 'fencingToken'>;
  beforeWrite?: () => Promise<void>;
}

/**
 * Reconciles Match state against active-cycle balls without acquiring the mutex.
 * Must only be called when already holding withMatchLock(matchId).
 *
 * Uses a MongoDB transaction with:
 * - conditional SimulatorLease fencing write (when lease is provided), and
 * - conditional Match update on the seq that was read (never lowers seq or rolls back state).
 */
export async function reconcileInsideLock(
  matchId: string,
  maxOversOrOptions: number | ReconcileOptions = env.INNINGS_MAX_OVERS
): Promise<boolean> {
  const opts: ReconcileOptions =
    typeof maxOversOrOptions === 'number'
      ? { maxOvers: maxOversOrOptions }
      : maxOversOrOptions;
  const maxOvers = opts.maxOvers ?? env.INNINGS_MAX_OVERS;

  let attempt = 0;
  while (attempt <= MAX_TX_RETRIES) {
    attempt += 1;
    const session = await mongoose.startSession();
    try {
      session.startTransaction();

      if (opts.lease) {
        const now = new Date();
        const verifiedLease = await SimulatorLease.findOneAndUpdate(
          {
            _id: matchId,
            ownerId: opts.lease.ownerId,
            fencingToken: opts.lease.fencingToken,
            expiresAt: { $gt: now },
          },
          { $set: { updatedAt: now } },
          { session, new: true }
        );
        if (!verifiedLease) {
          throw new LeaseNotHeldError(
            matchId,
            'Cannot reconcile Match without active simulator lease'
          );
        }
      }

      const match = await Match.findById(matchId).session(session);
      if (!match) {
        await session.abortTransaction();
        return false;
      }

      const latestBall = await Ball.findOne({
        matchId,
        cycle: { $gte: match.cycle },
      })
        .sort({ seq: -1 })
        .session(session)
        .lean<IBall>();

      if (!latestBall || latestBall.seq <= match.seq) {
        await session.abortTransaction();
        return false;
      }

      const cycleBalls = await Ball.find({
        matchId,
        cycle: latestBall.cycle,
      })
        .sort({ seq: 1 })
        .session(session)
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

      if (opts.beforeWrite) {
        await opts.beforeWrite();
      }

      // Conditional update on the seq that was read; never lower seq or roll back newer state
      const updated = await Match.findOneAndUpdate(
        { _id: matchId, seq: match.seq },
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
        },
        { session, new: true }
      );

      if (!updated) {
        await session.abortTransaction();
        if (attempt <= MAX_TX_RETRIES) {
          continue;
        }
        return false;
      }

      await commitTransactionWithRetry(session);
      return true;
    } catch (err) {
      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      if (err instanceof LeaseNotHeldError) {
        throw err;
      }
      if (isTransientTxError(err) && attempt <= MAX_TX_RETRIES) {
        await new Promise((r) => setTimeout(r, 20 * attempt));
        continue;
      }
      throw err;
    } finally {
      await session.endSession();
    }
  }

  return false;
}

/**
 * Startup reconciliation: acquires the per-match lock and repairs Match if behind Ball.
 */
export async function reconcileMatchState(
  matchId: string,
  maxOversOrOptions: number | ReconcileOptions = env.INNINGS_MAX_OVERS
): Promise<boolean> {
  return withMatchLock(matchId, () => reconcileInsideLock(matchId, maxOversOrOptions));
}

export interface SimulateBallOptions {
  delivery?: DeliveryInput;
  maxOvers?: number;
  hub?: MatchHub;
  maxRetries?: number;
  requestId?: string;
  lease?: Pick<LeaseInfo, 'ownerId' | 'fencingToken'>;
  injectAfterBallInsert?: () => Promise<void>;
  commitFn?: (session: mongoose.ClientSession) => Promise<void>;
  verifyCommittedBall?: (
    matchId: string,
    seq: number
  ) => Promise<{ ball: IBall | null; match: IMatch | null }>;
  verifyCommittedRequest?: (
    matchId: string,
    requestId: string
  ) => Promise<{ ball: IBall; match: IMatch; requestId: string } | null>;
  fetchMissedBalls?: (matchId: string, afterSeq: number, beforeSeq: number) => Promise<IBall[]>;
  computeLeaderboard?: (
    matchId: string,
    cycle: number
  ) => Promise<LeaderboardEntry[]>;
}

/**
 * Executes a single ball-delivery transaction + post-commit broadcast.
 * Callers should normally use simulateNextBall (which holds withMatchLock).
 */
export async function executeBallTransaction(
  matchId: string,
  options: SimulateBallOptions = {}
): Promise<{ ball: IBall; match: IMatch; replayed?: boolean }> {
  if (options.requestId) {
    const existing = await findCommittedSimulationRequest(matchId, options.requestId);
    if (existing) {
      return { ball: existing.ball, match: existing.match, replayed: true };
    }
  }

  const maxOvers = options.maxOvers ?? env.INNINGS_MAX_OVERS;
  const hub = options.hub ?? matchHub;
  const maxRetries = options.maxRetries ?? MAX_TX_RETRIES;

  let attempt = 0;
  let savedBall = null as IBall | null;
  let updatedMatch = null as IMatch | null;
  let overEndedCycle = null as number | null;
  const commitFn = options.commitFn ?? ((s: mongoose.ClientSession) => commitTransactionWithRetry(s));
  const verifyCommittedRequest = options.verifyCommittedRequest ?? findCommittedSimulationRequest;
  const verifyCommittedBall =
    options.verifyCommittedBall ??
    (async (id: string, seq: number) => {
      const [ball, match] = await Promise.all([
        Ball.findOne({ matchId: id, seq }).lean<IBall>(),
        Match.findById(id).lean<IMatch>(),
      ]);
      return { ball, match };
    });

  while (attempt <= maxRetries) {
    attempt += 1;
    const session = await mongoose.startSession();
    let attemptedSeq: number | null = null;
    let attemptedOverEndedCycle: number | null = null;
    try {
      session.startTransaction();

      // Conditional write on SimulatorLease inside the transaction so MongoDB
      // write-locks the lease document and prevents a stale owner from committing after takeover
      if (options.lease) {
        const now = new Date();
        const verifiedLease = await SimulatorLease.findOneAndUpdate(
          {
            _id: matchId,
            ownerId: options.lease.ownerId,
            fencingToken: options.lease.fencingToken,
            expiresAt: { $gt: now },
          },
          { $set: { updatedAt: now } },
          { session, new: true }
        );
        if (!verifiedLease) {
          throw new LeaseNotHeldError(
            matchId,
            'Lease expired or superseded by a newer fencing token'
          );
        }
      }

      const match = await Match.findById(matchId).session(session);
      if (!match) {
        throw new Error(`Match ${matchId} not found`);
      }

      const delivery = options.delivery ?? generateRandomDelivery();
      const applied = applyDelivery(match, delivery, maxOvers);
      attemptedSeq = applied.ballRecord.seq;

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

      if (options.requestId) {
        await SimulationRequest.create(
          [
            {
              matchId,
              requestId: options.requestId,
              ballSeq: applied.ballRecord.seq,
              ball: serializeBall(createdBall),
            },
          ],
          { session }
        );
      }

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
        attemptedOverEndedCycle = cycle;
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

      await commitFn(session);
      savedBall = createdBall;
      updatedMatch = nextMatch;
      break;
    } catch (err) {
      if (isUnknownCommitResult(err) && attemptedSeq !== null) {
        // Commit confirmation failed after retries: check DB by seq, accepting Match
        // only when match.seq >= attemptedSeq; retry a few times, else mark the gap.
        let sawCommittedBall = false;
        let verifyFailed = false;

        for (let verifyAttempt = 1; verifyAttempt <= MAX_VERIFY_RETRIES; verifyAttempt++) {
          try {
            if (options.requestId) {
              // When a requestId is present, require the exact SimulationRequest receipt so a
              // failover worker's commit at the same seq can never be returned for this request.
              const committed = await verifyCommittedRequest(matchId, options.requestId);
              if (committed) {
                sawCommittedBall = true;
                if (committed.match && committed.match.seq >= committed.ball.seq) {
                  savedBall = committed.ball;
                  updatedMatch = committed.match;
                  overEndedCycle = attemptedOverEndedCycle;
                  break;
                }
              } else {
                // Receipt not found in DB -> this requestId did not commit
                break;
              }
            } else {
              const verified = await verifyCommittedBall(matchId, attemptedSeq);
              if (verified.ball) {
                sawCommittedBall = true;
                if (verified.match && verified.match.seq >= attemptedSeq) {
                  savedBall = verified.ball;
                  updatedMatch = verified.match;
                  overEndedCycle = attemptedOverEndedCycle;
                  break;
                }
              } else {
                // Ball not found in DB -> did not commit
                break;
              }
            }
          } catch {
            verifyFailed = true;
          }

          if (verifyAttempt < MAX_VERIFY_RETRIES) {
            await new Promise((r) => setTimeout(r, 20 * verifyAttempt));
          }
        }

        if (savedBall && updatedMatch) {
          break;
        }

        if (sawCommittedBall || verifyFailed) {
          // Ball committed (or verification read failed) without a fresh Match snapshot:
          // mark broadcast gap so the next live ball delivers it in order.
          hub.markBroadcastGap(matchId);
          throw err;
        }
      }

      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      if (options.requestId && (err as { code?: number })?.code === 11000) {
        const existing = await findCommittedSimulationRequest(matchId, options.requestId);
        if (existing) {
          return { ball: existing.ball, match: existing.match, replayed: true };
        }
      }
      if (err instanceof LeaseNotHeldError) {
        // Authority lost: never run reconcile or write a Match snapshot
        throw err;
      }
      if (isTransientTxError(err) && attempt <= maxRetries) {
        await new Promise((r) => setTimeout(r, 20 * attempt));
        continue;
      }
      // Only reconcile under the active lease if one was required; never write Match after authority loss
      try {
        await reconcileInsideLock(matchId, { maxOvers, lease: options.lease });
      } catch (reconcileErr) {
        if (!(reconcileErr instanceof LeaseNotHeldError)) {
          console.error('Post-failure reconcile error:', reconcileErr);
        }
      }
      throw err;
    } finally {
      await session.endSession();
    }
  }

  if (!savedBall || !updatedMatch) {
    throw new Error(`Failed to simulate ball for match ${matchId}`);
  }

  // If a prior unconfirmed commit left a broadcast gap, deliver missed committed balls in order first.
  // If this recovery query fails, keep the gap pending, do NOT broadcast savedBall ahead of it,
  // and still return success for the already-committed ball.
  const fetchMissedBalls =
    options.fetchMissedBalls ??
    (async (id: string, afterSeq: number, beforeSeq: number) =>
      Ball.find({ matchId: id, seq: { $gt: afterSeq, $lt: beforeSeq } })
        .sort({ seq: 1 })
        .lean<IBall[]>());

  let gapBlocksBroadcast = false;
  if (hub.hasBroadcastGap(matchId)) {
    try {
      const lastSent = hub.getLastBroadcastSeq(matchId);
      const missedBalls = await fetchMissedBalls(matchId, lastSent, savedBall.seq);
      for (const missed of missedBalls) {
        hub.broadcast(matchId, serializeBall(missed));
      }
      hub.clearBroadcastGap(matchId);
    } catch (err) {
      gapBlocksBroadcast = true;
      console.error('Missed-ball broadcast recovery query failed; keeping gap pending:', err);
    }
  }

  // Broadcast only after transaction commit (at most once per seq, and never ahead of an unresolved gap)
  if (!gapBlocksBroadcast) {
    if (savedBall.seq > hub.getLastBroadcastSeq(matchId)) {
      hub.broadcast(matchId, serializeBall(savedBall));
    }
    hub.broadcast(matchId, {
      type: 'score',
      matchId,
      seq: updatedMatch.seq,
      match: serializeMatch(updatedMatch),
    });
  }

  if (overEndedCycle !== null) {
    try {
      const computeFn = options.computeLeaderboard ?? ((id: string) => computeLeaderboard(id));
      const entries = await computeFn(matchId, overEndedCycle);
      hub.broadcast(matchId, {
        type: 'leaderboard',
        matchId,
        cycle: overEndedCycle,
        entries,
      });
    } catch (err) {
      // Ball delivery is already durably committed; isolate post-commit leaderboard errors
      console.error('Post-commit leaderboard refresh/broadcast error:', err);
    }
  }

  try {
    ballCommittedListener?.(savedBall, updatedMatch);
  } catch (err) {
    console.error('Ball listener error:', err);
  }

  return { ball: savedBall, match: updatedMatch };
}

export async function simulateNextBall(
  matchId: string,
  options: SimulateBallOptions = {}
): Promise<{ ball: IBall; match: IMatch; replayed?: boolean }> {
  if (!options.requestId) {
    return withMatchLock(matchId, () => executeBallTransaction(matchId, options));
  }

  const key = simulationRequestKey(matchId, options.requestId);
  activeSimulationRequests.set(key, (activeSimulationRequests.get(key) ?? 0) + 1);
  try {
    return await withMatchLock(matchId, () => executeBallTransaction(matchId, options));
  } finally {
    const remaining = (activeSimulationRequests.get(key) ?? 1) - 1;
    if (remaining <= 0) {
      activeSimulationRequests.delete(key);
    } else {
      activeSimulationRequests.set(key, remaining);
    }
  }
}

export async function computeLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
  const rows = await Prediction.aggregate<{
    _id: mongoose.Types.ObjectId;
    points: number;
    correct: number;
    total: number;
    name: string;
  }>([
    { $match: { matchId, scored: true, void: false } },
    {
      $group: {
        _id: '$userId',
        points: { $sum: { $ifNull: ['$points', 0] } },
        correct: { $sum: { $cond: [{ $eq: ['$points', 10] }, 1, 0] } },
        total: { $sum: 1 },
      },
    },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        as: 'user',
      },
    },
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
    {
      $addFields: {
        name: { $ifNull: ['$user.name', 'Fan'] },
        nameLower: { $toLower: { $ifNull: ['$user.name', 'Fan'] } },
      },
    },
    { $sort: { points: -1, correct: -1, nameLower: 1, name: 1, _id: 1 } },
    { $limit: 50 },
  ]);

  return rows.map((r, idx) => ({
    rank: idx + 1,
    userId: String(r._id),
    name: r.name,
    points: r.points,
    correct: r.correct,
    total: r.total,
  }));
}

export async function computeCycleLeaderboard(
  matchId: string,
  _cycle?: number
): Promise<LeaderboardEntry[]> {
  return computeLeaderboard(matchId);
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

export interface SimulatorRunnerOptions {
  ownerId?: string;
  leaseTtlMs?: number;
  renewIntervalMs?: number;
  ballIntervalMs?: number;
  pruneIntervalMs?: number;
  hub?: MatchHub;
  allowInTest?: boolean;
}

export class SimulatorRunner {
  readonly matchId: string;
  readonly ownerId: string;
  private readonly leaseTtlMs: number;
  private readonly renewIntervalMs: number;
  private readonly ballIntervalMs: number;
  private readonly pruneIntervalMs: number;
  private readonly hub: MatchHub;
  private readonly allowInTest: boolean;

  private running = false;
  private currentLease: LeaseInfo | null = null;
  private ballTimer: NodeJS.Timeout | null = null;
  private tickInFlight = false;
  private renewTimer: NodeJS.Timeout | null = null;
  private pruneTimer: NodeJS.Timeout | null = null;

  constructor(matchId = 'demo', options: SimulatorRunnerOptions = {}) {
    this.matchId = matchId;
    this.ownerId = options.ownerId ?? crypto.randomUUID();
    this.leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    this.renewIntervalMs = options.renewIntervalMs ?? DEFAULT_LEASE_RENEW_MS;
    this.ballIntervalMs = options.ballIntervalMs ?? env.BALL_INTERVAL_MS;
    this.pruneIntervalMs = options.pruneIntervalMs ?? 60_000;
    this.hub = options.hub ?? matchHub;
    this.allowInTest = options.allowInTest ?? false;
  }

  getActiveLease(): LeaseInfo | null {
    if (!this.currentLease) return null;
    if (this.currentLease.expiresAt.getTime() <= Date.now()) {
      this.currentLease = null;
      return null;
    }
    return this.currentLease;
  }

  async tryAcquire(): Promise<LeaseInfo | null> {
    const acquired = await acquireLease(this.matchId, this.ownerId, this.leaseTtlMs);
    this.currentLease = acquired;
    return acquired;
  }

  async tryRenew(): Promise<LeaseInfo | null> {
    if (!this.currentLease) {
      return null;
    }
    const renewed = await renewLease(
      this.matchId,
      this.ownerId,
      this.currentLease.fencingToken,
      this.leaseTtlMs
    );
    this.currentLease = renewed;
    if (!renewed) {
      this.stopBallTimer();
      this.hub.closeMatchClients(this.matchId, 1001, 'Simulator lease lost; reconnect');
    }
    return renewed;
  }

  clearLocalLease(closeClients = false): void {
    this.currentLease = null;
    this.stopBallTimer();
    if (closeClients) {
      this.hub.closeMatchClients(this.matchId, 1001, 'Simulator lease lost; reconnect');
    }
  }

  async release(): Promise<boolean> {
    const lease = this.currentLease;
    this.currentLease = null;
    this.stopBallTimer();
    if (!lease) {
      return releaseLease(this.matchId, this.ownerId);
    }
    return releaseLease(this.matchId, this.ownerId, lease.fencingToken);
  }

  async tickOnce(options: Omit<SimulateBallOptions, 'lease' | 'hub'> = {}) {
    const lease = this.getActiveLease();
    if (!lease) {
      throw new LeaseNotHeldError(this.matchId);
    }
    try {
      return await simulateNextBall(this.matchId, {
        ...options,
        hub: this.hub,
        lease: { ownerId: lease.ownerId, fencingToken: lease.fencingToken },
      });
    } catch (err) {
      if (err instanceof LeaseNotHeldError) {
        this.currentLease = null;
        this.stopBallTimer();
        this.hub.closeMatchClients(this.matchId, 1001, 'Simulator lease lost; reconnect');
      }
      throw err;
    }
  }

  start(): void {
    if (!this.allowInTest && (env.NODE_ENV === 'test' || process.env.VITEST)) {
      return;
    }
    if (this.running) return;
    this.running = true;

    const runRenewOrAcquireLoop = () => {
      if (!this.running) return;
      this.renewTimer = setTimeout(async () => {
        try {
          if (this.currentLease) {
            const renewed = await this.tryRenew();
            if (renewed) {
              this.ensureBallTimerRunning();
            } else {
              console.warn(`Simulator lease lost for match ${this.matchId}; pausing ticks`);
            }
          } else {
            const acquired = await this.tryAcquire();
            if (acquired) {
              await reconcileMatchState(this.matchId, { lease: acquired });
              this.ensureBallTimerRunning();
            }
          }
        } catch (err) {
          const hadLease = this.currentLease !== null;
          console.error('Simulator lease loop error:', err);
          this.currentLease = null;
          this.stopBallTimer();
          if (hadLease) {
            this.hub.closeMatchClients(this.matchId, 1001, 'Simulator lease lost; reconnect');
          }
        } finally {
          runRenewOrAcquireLoop();
        }
      }, this.renewIntervalMs);
    };

    const runPruneLoop = () => {
      if (!this.running) return;
      this.pruneTimer = setTimeout(async () => {
        try {
          if (this.getActiveLease()) {
            await pruneOldBalls(this.matchId);
          }
        } catch (err) {
          console.error('Retention prune error:', err);
        } finally {
          runPruneLoop();
        }
      }, this.pruneIntervalMs);
    };

    // Attempt immediate acquisition, then reconcile under lease before starting ticks
    void this.tryAcquire()
      .then(async (acquired) => {
        if (acquired && this.running) {
          await reconcileMatchState(this.matchId, { lease: acquired });
          if (this.running) {
            this.ensureBallTimerRunning();
          }
        }
      })
      .catch((err) => {
        console.error('Initial simulator lease acquisition error:', err);
      })
      .finally(() => {
        runRenewOrAcquireLoop();
        runPruneLoop();
      });
  }

  stop(): void {
    this.running = false;
    this.stopBallTimer();
    if (this.renewTimer) {
      clearTimeout(this.renewTimer);
      this.renewTimer = null;
    }
    if (this.pruneTimer) {
      clearTimeout(this.pruneTimer);
      this.pruneTimer = null;
    }
  }

  private ensureBallTimerRunning(): void {
    // An in-flight tick is already part of an active chain; never start a second chain
    if (!this.running || this.ballTimer || this.tickInFlight) return;
    const scheduleNextBall = () => {
      if (!this.running || !this.getActiveLease() || this.ballTimer || this.tickInFlight) {
        return;
      }
      this.ballTimer = setTimeout(async () => {
        this.ballTimer = null;
        if (!this.running || !this.getActiveLease()) return;
        this.tickInFlight = true;
        let lostLease = false;
        try {
          await this.tickOnce();
        } catch (err) {
          if (err instanceof LeaseNotHeldError) {
            lostLease = true;
            console.warn('Simulator tick skipped: lease no longer held');
          } else {
            console.error('Simulator tick error:', err);
          }
        } finally {
          this.tickInFlight = false;
        }
        if (!lostLease) {
          scheduleNextBall();
        }
      }, this.ballIntervalMs);
    };
    scheduleNextBall();
  }

  private stopBallTimer(): void {
    if (this.ballTimer) {
      clearTimeout(this.ballTimer);
      this.ballTimer = null;
    }
  }
}

export const demoSimulator = new SimulatorRunner('demo');

/**
 * Acquires the simulator lease and runs startup reconciliation.
 * Treats LeaseNotHeldError as loss of authority (keeps serving as standby).
 * Any other error is rethrown to fail startup.
 */
export async function reconcileOnStartup(
  matchId = 'demo',
  runner: Pick<SimulatorRunner, 'tryAcquire' | 'clearLocalLease'> = demoSimulator,
  reconcileFn: typeof reconcileMatchState = reconcileMatchState
): Promise<boolean> {
  const initialLease = await runner.tryAcquire();
  if (!initialLease) {
    return false;
  }
  try {
    return await reconcileFn(matchId, { lease: initialLease });
  } catch (err) {
    if (err instanceof LeaseNotHeldError) {
      runner.clearLocalLease(true);
      console.warn(
        `Startup reconcile lost lease authority for match "${matchId}"; continuing in standby`
      );
      return false;
    }
    throw err;
  }
}

export function startDemoSimulator(matchId = 'demo'): void {
  if (matchId === demoSimulator.matchId) {
    demoSimulator.start();
    return;
  }
  const runner = new SimulatorRunner(matchId);
  runner.start();
}

export function stopDemoSimulator(): void {
  demoSimulator.stop();
}
