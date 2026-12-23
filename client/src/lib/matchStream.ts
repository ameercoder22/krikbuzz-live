import type { BallsResponse, SerializedBall, SerializedMatch, ServerWsMessage } from '../types/api';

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
  lastMessageAt: string | null;
  historyStatus: HistoryStatus;
  historyGapFromSeq: number | null;
  historyGapToSeq: number | null;
  historyError: string | null;
  historyTruncatedBeforeSeq: number | null;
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
    lastMessageAt: null,
    historyStatus: 'complete',
    historyGapFromSeq: null,
    historyGapToSeq: null,
    historyError: null,
    historyTruncatedBeforeSeq: null,
  };
}

export function getReconnectSince(state: MatchStreamState): number {
  return Math.max(0, state.lastBallSeq);
}

function isNewerAuthoritativeMatch(
  state: MatchStreamState,
  candidate: SerializedMatch,
  allowSameSeq: boolean
): boolean {
  if (!state.match || state.scoreCycle === null) {
    return true;
  }
  if (candidate.cycle > state.scoreCycle) {
    return true;
  }
  if (candidate.cycle < state.scoreCycle) {
    return false;
  }
  if (candidate.seq > state.scoreSeq) {
    return true;
  }
  if (candidate.seq < state.scoreSeq) {
    return false;
  }
  if (allowSameSeq) {
    return true;
  }
  return candidate.updatedAt !== state.match.updatedAt;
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
      const nextSince = Math.max(0, msg.match.oldestRetainedSeq - 1);
      if (msg.match.seq === 0) {
        return {
          match: msg.match,
          scoreSeq: msg.match.seq,
          scoreCycle: msg.match.cycle,
          balls: [],
          seenSeqs: new Set<number>(),
          lastBallSeq: nextSince,
          activeCycle: msg.match.cycle,
          hasResynced: true,
          resyncCount: state.resyncCount + 1,
          lastMessageAt: receivedAtIso,
          historyStatus: 'complete',
          historyGapFromSeq: null,
          historyGapToSeq: null,
          historyError: null,
          historyTruncatedBeforeSeq: null,
        };
      }
      if (msg.match.oldestRetainedSeq > msg.match.seq) {
        return {
          match: msg.match,
          scoreSeq: msg.match.seq,
          scoreCycle: msg.match.cycle,
          balls: [],
          seenSeqs: new Set<number>(),
          lastBallSeq: Math.min(nextSince, msg.match.seq),
          activeCycle: msg.match.cycle,
          hasResynced: true,
          resyncCount: state.resyncCount + 1,
          lastMessageAt: receivedAtIso,
          historyStatus: 'truncated',
          historyGapFromSeq: null,
          historyGapToSeq: null,
          historyError: null,
          historyTruncatedBeforeSeq: msg.match.oldestRetainedSeq,
        };
      }
      return {
        match: msg.match,
        scoreSeq: msg.match.seq,
        scoreCycle: msg.match.cycle,
        balls: [],
        seenSeqs: new Set<number>(),
        lastBallSeq: nextSince,
        activeCycle: msg.match.cycle,
        hasResynced: true,
        resyncCount: state.resyncCount + 1,
        lastMessageAt: receivedAtIso,
        historyStatus: 'incomplete',
        historyGapFromSeq: msg.match.oldestRetainedSeq,
        historyGapToSeq: msg.match.seq,
        historyError: null,
        historyTruncatedBeforeSeq:
          msg.match.oldestRetainedSeq > 1 ? msg.match.oldestRetainedSeq : null,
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
      if (!isNewerAuthoritativeMatch(state, msg.match, true)) {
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
    case 'chat':
      // Handled in Milestones 4 and 5
      return state;
  }
}

export function applyMatchSnapshot(
  state: MatchStreamState,
  match: SerializedMatch
): MatchStreamState {
  if (!isNewerAuthoritativeMatch(state, match, false)) {
    return state;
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
