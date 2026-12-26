import type {
  BallsResponse,
  LeaderboardEntry,
  SerializedBall,
  SerializedMatch,
  ServerWsMessage,
} from '../types/api';

export const MAX_CLIENT_BALLS = 500;

export type HistoryStatus = 'complete' | 'recovering' | 'truncated' | 'incomplete';

export interface MatchStreamState {
  match: SerializedMatch | null;
  scoreSeq: number;
  scoreCycle: number | null;
  balls: SerializedBall[];
  seenSeqs: Set<number>;
  lastBallSeq: number;
  activeCycle: number | null;
  hasResynced: boolean;
  resyncCount: number;
  rollbackEpoch: number;
  lastMessageAt: string | null;
  historyStatus: HistoryStatus;
  historyGapFromSeq: number | null;
  historyGapToSeq: number | null;
  historyError: string | null;
  historyTruncatedBeforeSeq: number | null;
  leaderboard: LeaderboardEntry[] | null;
  leaderboardVersion: number;
}

export function createInitialMatchStreamState(
  initialMatch: SerializedMatch | null = null
): MatchStreamState {
  return {
    match: initialMatch,
    // Track authoritative scoreboard snapshot version separately from delivery cursor.
    scoreSeq: initialMatch?.seq ?? 0,
    scoreCycle: initialMatch?.cycle ?? null,
    balls: [],
    seenSeqs: new Set<number>(),
    // Start at 0 so the first WS connect replays retained balls from the server.
    lastBallSeq: 0,
    activeCycle: initialMatch?.cycle ?? null,
    hasResynced: false,
    resyncCount: 0,
    rollbackEpoch: 0,
    lastMessageAt: null,
    historyStatus: 'complete',
    historyGapFromSeq: null,
    historyGapToSeq: null,
    historyError: null,
    historyTruncatedBeforeSeq: null,
    leaderboard: null,
    leaderboardVersion: 0,
  };
}

export function getReconnectSince(state: MatchStreamState): number {
  return Math.max(0, state.lastBallSeq);
}

function parseTimestampMs(ts?: string | null): number | null {
  if (typeof ts !== 'string' || ts.trim().length === 0) {
    return null;
  }
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Compares two authoritative match snapshots by:
 *   1. cycle (ascending)
 *   2. seq (ascending)
 *   3. updatedAt timestamp (ascending, only when both parse cleanly and differ)
 *
 * Returns >0 if candidate is newer, <0 if candidate is older, or 0 if equivalent
 * (including when timestamps are equal or absent/unparseable).
 */
export function compareMatchSnapshots(
  candidate: SerializedMatch,
  current: SerializedMatch
): number {
  if (candidate.cycle !== current.cycle) {
    return candidate.cycle > current.cycle ? 1 : -1;
  }
  if (candidate.seq !== current.seq) {
    return candidate.seq > current.seq ? 1 : -1;
  }
  const candidateMs = parseTimestampMs(candidate.updatedAt);
  const currentMs = parseTimestampMs(current.updatedAt);
  if (candidateMs !== null && currentMs !== null && candidateMs !== currentMs) {
    return candidateMs > currentMs ? 1 : -1;
  }
  return 0;
}

export function isSnapshotAtLeastAsNew(
  current: SerializedMatch | null,
  candidate: SerializedMatch
): boolean {
  if (!current) return true;
  return compareMatchSnapshots(candidate, current) >= 0;
}

export function selectNewerMatchSnapshot(
  current: SerializedMatch | null,
  candidate: SerializedMatch
): SerializedMatch {
  if (!current) return candidate;
  return compareMatchSnapshots(candidate, current) >= 0 ? candidate : current;
}

/**
 * Returns true when `candidate` represents an intentional server reset back to
 * `seq === 0` carrying a strictly newer `updatedAt` timestamp than `current`.
 */
export function isIntentionalResetSnapshot(
  current: SerializedMatch | null,
  candidate: SerializedMatch
): boolean {
  if (!current) return false;
  if (candidate.seq !== 0) return false;
  if (candidate.cycle >= current.cycle && current.seq === 0) return false;
  const candidateMs = parseTimestampMs(candidate.updatedAt);
  const currentMs = parseTimestampMs(current.updatedAt);
  return candidateMs !== null && currentMs !== null && candidateMs > currentMs;
}

export interface MergeCachedMatchSnapshotOptions {
  currentResetGeneration?: number;
  expectedResetGeneration?: number;
}

/**
 * Merges a cached match snapshot with an incoming snapshot: honors intentional
 * resets back to `seq === 0` (strictly newer timestamp) while keeping normal
 * cycle-first, sequence-second, timestamp-third ordering for all other updates.
 * When reset generation options are provided and differ, ignores the stale
 * candidate from an older generation.
 */
export function mergeCachedMatchSnapshot(
  current: SerializedMatch | null,
  candidate: SerializedMatch,
  options?: MergeCachedMatchSnapshotOptions
): SerializedMatch {
  if (!current) return candidate;
  if (
    options?.currentResetGeneration !== undefined &&
    options?.expectedResetGeneration !== undefined &&
    options.currentResetGeneration !== options.expectedResetGeneration
  ) {
    return current;
  }
  if (isIntentionalResetSnapshot(current, candidate)) {
    return candidate;
  }
  return selectNewerMatchSnapshot(current, candidate);
}

function insertBallSorted(existing: SerializedBall[], next: SerializedBall): SerializedBall[] {
  if (existing.length === 0 || next.seq > existing[existing.length - 1].seq) {
    const appended = [...existing, next];
    return appended.length > MAX_CLIENT_BALLS
      ? appended.slice(appended.length - MAX_CLIENT_BALLS)
      : appended;
  }

  const copy = [...existing, next].sort((a, b) => a.seq - b.seq);
  return copy.length > MAX_CLIENT_BALLS ? copy.slice(copy.length - MAX_CLIENT_BALLS) : copy;
}

export function applyWsMessage(
  state: MatchStreamState,
  msg: ServerWsMessage,
  receivedAtIso: string = new Date().toISOString()
): MatchStreamState {
  switch (msg.type) {
    case 'resync': {
      const currentMatch = state.match;
      const candidateMs = parseTimestampMs(msg.match.updatedAt);
      const currentMs = parseTimestampMs(currentMatch?.updatedAt);
      const isStrictlyOlderTs =
        currentMatch !== null &&
        candidateMs !== null &&
        currentMs !== null &&
        candidateMs < currentMs;

      // Preserve explicit server rollbacks (client ahead of server) and intentional
      // resets to seq === 0 (unless the seq === 0 snapshot is provably older by timestamp).
      const isServerRollback =
        msg.reason === 'ahead' || (msg.match.seq === 0 && !isStrictlyOlderTs);
      const acceptScoreboard =
        isServerRollback || isSnapshotAtLeastAsNew(currentMatch, msg.match);

      // Ignore delayed older-cycle resyncs so they neither roll back the scoreboard
      // nor wipe active-cycle ball history.
      if (!isServerRollback && currentMatch && msg.match.cycle < currentMatch.cycle) {
        return state;
      }

      // Ignore delayed stale seq === 0 resyncs carrying a strictly older timestamp.
      if (msg.match.seq === 0 && !acceptScoreboard) {
        return state;
      }

      const nextMatch = acceptScoreboard ? msg.match : currentMatch!;
      const nextActiveCycle = isServerRollback
        ? msg.match.cycle
        : Math.max(state.activeCycle ?? nextMatch.cycle, nextMatch.cycle);
      const didRollback =
        isServerRollback &&
        currentMatch !== null &&
        compareMatchSnapshots(msg.match, currentMatch) < 0;
      const nextRollbackEpoch = didRollback ? state.rollbackEpoch + 1 : state.rollbackEpoch;
      const nextSince = Math.max(0, msg.match.oldestRetainedSeq - 1);

      if (msg.match.seq === 0) {
        return {
          match: nextMatch,
          scoreSeq: nextMatch.seq,
          scoreCycle: nextMatch.cycle,
          balls: [],
          seenSeqs: new Set<number>(),
          lastBallSeq: nextSince,
          activeCycle: nextActiveCycle,
          hasResynced: true,
          resyncCount: state.resyncCount + 1,
          rollbackEpoch: nextRollbackEpoch,
          lastMessageAt: receivedAtIso,
          historyStatus: 'complete',
          historyGapFromSeq: null,
          historyGapToSeq: null,
          historyError: null,
          historyTruncatedBeforeSeq: null,
          leaderboard: state.leaderboard,
          leaderboardVersion: state.leaderboardVersion,
        };
      }
      if (msg.match.oldestRetainedSeq > nextMatch.seq) {
        return {
          match: nextMatch,
          scoreSeq: nextMatch.seq,
          scoreCycle: nextMatch.cycle,
          balls: [],
          seenSeqs: new Set<number>(),
          lastBallSeq: Math.min(nextSince, nextMatch.seq),
          activeCycle: nextActiveCycle,
          hasResynced: true,
          resyncCount: state.resyncCount + 1,
          rollbackEpoch: nextRollbackEpoch,
          lastMessageAt: receivedAtIso,
          historyStatus: 'truncated',
          historyGapFromSeq: null,
          historyGapToSeq: null,
          historyError: null,
          historyTruncatedBeforeSeq: msg.match.oldestRetainedSeq,
          leaderboard: state.leaderboard,
          leaderboardVersion: state.leaderboardVersion,
        };
      }
      return {
        match: nextMatch,
        scoreSeq: nextMatch.seq,
        scoreCycle: nextMatch.cycle,
        balls: [],
        seenSeqs: new Set<number>(),
        lastBallSeq: nextSince,
        activeCycle: nextActiveCycle,
        hasResynced: true,
        resyncCount: state.resyncCount + 1,
        rollbackEpoch: nextRollbackEpoch,
        lastMessageAt: receivedAtIso,
        historyStatus: 'incomplete',
        historyGapFromSeq: msg.match.oldestRetainedSeq,
        historyGapToSeq: nextMatch.seq,
        historyError: null,
        historyTruncatedBeforeSeq:
          msg.match.oldestRetainedSeq > 1 ? msg.match.oldestRetainedSeq : null,
        leaderboard: state.leaderboard,
        leaderboardVersion: state.leaderboardVersion,
      };
    }

    case 'ball': {
      if (state.seenSeqs.has(msg.seq) || msg.seq <= state.lastBallSeq) {
        return state;
      }

      const nextSeen = new Set(state.seenSeqs);
      nextSeen.add(msg.seq);

      const isNewCycle = state.activeCycle !== null && msg.cycle > state.activeCycle;
      const nextBalls = isNewCycle ? [msg] : insertBallSorted(state.balls, msg);
      const nextCycle =
        state.activeCycle === null ? msg.cycle : Math.max(state.activeCycle, msg.cycle);

      let nextLastBallSeq = state.lastBallSeq;
      let nextHistoryStatus = state.historyStatus;
      let nextHistoryGapFromSeq = state.historyGapFromSeq;
      let nextHistoryGapToSeq = state.historyGapToSeq;
      let nextHistoryError = state.historyError;

      if (state.historyGapFromSeq !== null) {
        while (nextSeen.has(nextLastBallSeq + 1)) {
          nextLastBallSeq += 1;
        }
        if (state.historyGapToSeq !== null && nextLastBallSeq >= state.historyGapToSeq) {
          nextHistoryGapFromSeq = null;
          nextHistoryGapToSeq = null;
          nextHistoryError = null;
          nextHistoryStatus = state.historyTruncatedBeforeSeq !== null ? 'truncated' : 'complete';
        } else {
          nextHistoryGapFromSeq = nextLastBallSeq + 1;
          nextHistoryGapToSeq = state.historyGapToSeq;
          nextHistoryStatus = state.historyStatus;
        }
      } else {
        nextLastBallSeq = Math.max(state.lastBallSeq, msg.seq);
      }

      // Do NOT advance match/scoreSeq from a ball delivery; only authoritative
      // score/resync/live snapshots may update the scoreboard state.
      return {
        ...state,
        balls: nextBalls,
        seenSeqs: nextSeen,
        lastBallSeq: nextLastBallSeq,
        activeCycle: nextCycle,
        lastMessageAt: receivedAtIso,
        historyStatus: nextHistoryStatus,
        historyGapFromSeq: nextHistoryGapFromSeq,
        historyGapToSeq: nextHistoryGapToSeq,
        historyError: nextHistoryError,
      };
    }

    case 'score':
    case 'live': {
      if (!isSnapshotAtLeastAsNew(state.match, msg.match)) {
        return state;
      }

      return {
        ...state,
        match: msg.match,
        scoreSeq: msg.match.seq,
        scoreCycle: msg.match.cycle,
        activeCycle:
          state.activeCycle === null
            ? msg.match.cycle
            : Math.max(state.activeCycle, msg.match.cycle),
        lastMessageAt: receivedAtIso,
      };
    }

    case 'commentary': {
      const idx = state.balls.findIndex((b) => b.seq === msg.seq);
      if (idx === -1) {
        return state;
      }
      if (state.balls[idx].commentary === msg.commentary) {
        return state;
      }
      const nextBalls = [...state.balls];
      nextBalls[idx] = { ...nextBalls[idx], commentary: msg.commentary };
      return {
        ...state,
        balls: nextBalls,
        lastMessageAt: receivedAtIso,
      };
    }

    case 'leaderboard':
      return {
        ...state,
        leaderboard: msg.entries,
        leaderboardVersion: state.leaderboardVersion + 1,
        lastMessageAt: receivedAtIso,
      };

    case 'chat':
      // Chat is kept outside the match stream: see liveChat in useMatchSocket.
      return state;
  }
}

export interface ApplyMatchSnapshotOptions {
  expectedRollbackEpoch?: number;
  keepExistingOnEqual?: boolean;
}

export function applyMatchSnapshot(
  state: MatchStreamState,
  match: SerializedMatch,
  options?: ApplyMatchSnapshotOptions
): MatchStreamState {
  if (
    options?.expectedRollbackEpoch !== undefined &&
    state.rollbackEpoch !== options.expectedRollbackEpoch
  ) {
    return state;
  }
  if (state.match === match) {
    return state;
  }
  const intentionalReset = isIntentionalResetSnapshot(state.match, match);
  if (intentionalReset) {
    return {
      ...state,
      match,
      scoreSeq: match.seq,
      scoreCycle: match.cycle,
      balls: [],
      seenSeqs: new Set<number>(),
      lastBallSeq: Math.min(match.seq, Math.max(0, match.oldestRetainedSeq - 1)),
      activeCycle: match.cycle,
      resyncCount: state.resyncCount + 1,
      rollbackEpoch: state.rollbackEpoch + 1,
      historyStatus: 'complete',
      historyGapFromSeq: null,
      historyGapToSeq: null,
      historyError: null,
      historyTruncatedBeforeSeq: null,
    };
  }
  if (state.match !== null) {
    const cmp = compareMatchSnapshots(match, state.match);
    if (cmp < 0 || (cmp === 0 && options?.keepExistingOnEqual)) {
      return state;
    }
    if (cmp === 0 && JSON.stringify(state.match) === JSON.stringify(match)) {
      return state;
    }
  }
  return {
    ...state,
    match,
    scoreSeq: match.seq,
    scoreCycle: match.cycle,
    activeCycle: Math.max(state.activeCycle ?? match.cycle, match.cycle),
  };
}

export function needsHistoryRecovery(state: MatchStreamState): boolean {
  return state.historyGapFromSeq !== null;
}

export function markHistoryRecovering(state: MatchStreamState): MatchStreamState {
  if (state.historyGapFromSeq === null) {
    return state;
  }
  return {
    ...state,
    historyStatus: 'recovering',
    historyError: null,
  };
}

export function applyHistoryRecoveryError(
  state: MatchStreamState,
  errorMessage: string
): MatchStreamState {
  if (state.historyGapFromSeq === null) {
    return state;
  }
  return {
    ...state,
    historyStatus: 'incomplete',
    historyError: errorMessage,
  };
}

export function applyRecoveredBalls(
  state: MatchStreamState,
  response: BallsResponse,
  receivedAtIso: string = new Date().toISOString()
): MatchStreamState {
  const bySeq = new Map<number, SerializedBall>();
  for (const ball of state.balls) {
    bySeq.set(ball.seq, ball);
  }
  for (const ball of response.balls) {
    const existing = bySeq.get(ball.seq);
    if (!existing) {
      bySeq.set(ball.seq, ball);
    } else if (!existing.commentary && ball.commentary) {
      bySeq.set(ball.seq, { ...existing, commentary: ball.commentary });
    }
  }

  let nextActiveCycle = state.activeCycle;
  if (state.match) {
    nextActiveCycle =
      nextActiveCycle === null ? state.match.cycle : Math.max(nextActiveCycle, state.match.cycle);
  }
  for (const ball of response.balls) {
    nextActiveCycle =
      nextActiveCycle === null ? ball.cycle : Math.max(nextActiveCycle, ball.cycle);
  }

  const mergedSorted = [...bySeq.values()]
    .filter((b) => nextActiveCycle === null || b.cycle === nextActiveCycle)
    .sort((a, b) => a.seq - b.seq);
  const nextBalls =
    mergedSorted.length > MAX_CLIENT_BALLS
      ? mergedSorted.slice(mergedSorted.length - MAX_CLIENT_BALLS)
      : mergedSorted;

  const rawSeen = new Set(state.seenSeqs);
  for (const ball of response.balls) {
    rawSeen.add(ball.seq);
  }

  let nextTruncatedBefore = state.historyTruncatedBeforeSeq;
  let nextLastBallSeq = state.lastBallSeq;

  const recoveryBoundary = response.recoveryFromSeq ?? response.oldestRetainedSeq;
  if (response.truncated && typeof recoveryBoundary === 'number') {
    nextTruncatedBefore = Math.max(nextTruncatedBefore ?? 0, recoveryBoundary);
    const knownCap = Math.max(state.match?.seq ?? 0, state.historyGapToSeq ?? 0, state.lastBallSeq);
    const prunedFloor = Math.min(Math.max(0, recoveryBoundary - 1), knownCap);
    nextLastBallSeq = Math.max(nextLastBallSeq, prunedFloor);
  }

  while (rawSeen.has(nextLastBallSeq + 1)) {
    nextLastBallSeq += 1;
  }

  const nextSeen = new Set<number>();
  for (const ball of nextBalls) {
    nextSeen.add(ball.seq);
  }
  for (const seq of rawSeen) {
    if (seq > nextLastBallSeq) {
      nextSeen.add(seq);
    }
  }

  const targetSeq = state.historyGapToSeq ?? state.match?.seq ?? 0;
  if (nextLastBallSeq >= targetSeq) {
    return {
      ...state,
      balls: nextBalls,
      seenSeqs: nextSeen,
      lastBallSeq: nextLastBallSeq,
      activeCycle: nextActiveCycle,
      lastMessageAt: receivedAtIso,
      historyStatus: nextTruncatedBefore !== null ? 'truncated' : 'complete',
      historyGapFromSeq: null,
      historyGapToSeq: null,
      historyError: null,
      historyTruncatedBeforeSeq: nextTruncatedBefore,
    };
  }

  return {
    ...state,
    balls: nextBalls,
    seenSeqs: nextSeen,
    lastBallSeq: nextLastBallSeq,
    activeCycle: nextActiveCycle,
    lastMessageAt: receivedAtIso,
    historyStatus: 'incomplete',
    historyGapFromSeq: nextLastBallSeq + 1,
    historyGapToSeq: targetSeq,
    historyError: 'Some retained deliveries could not be recovered from the server.',
    historyTruncatedBeforeSeq: nextTruncatedBefore,
  };
}
