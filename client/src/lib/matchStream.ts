import type { SerializedBall, SerializedMatch, ServerWsMessage } from '../types/api';

export const MAX_CLIENT_BALLS = 500;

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

      // Do NOT advance match/scoreSeq from a ball delivery; only authoritative
      // score/resync/live snapshots may update the scoreboard state.
      return {
        ...state,
        balls: nextBalls,
        seenSeqs: nextSeen,
        lastBallSeq: msg.seq,
        activeCycle: nextCycle,
        lastMessageAt: receivedAtIso,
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
