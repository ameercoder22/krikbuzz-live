import type { SerializedBall, SerializedMatch, ServerWsMessage } from '../types/api';

export const MAX_CLIENT_BALLS = 500;

export interface MatchStreamState {
  match: SerializedMatch | null;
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

      const nextMatch =
        state.match && msg.seq > state.match.seq
          ? { ...state.match, seq: msg.seq, cycle: Math.max(state.match.cycle, msg.cycle) }
          : state.match;

      return {
        ...state,
        match: nextMatch,
        balls: nextBalls,
        seenSeqs: nextSeen,
        lastBallSeq: msg.seq,
        activeCycle: nextCycle,
        lastMessageAt: receivedAtIso,
      };
    }

    case 'score': {
      const shouldUpdate =
        !state.match ||
        msg.match.cycle > state.match.cycle ||
        (msg.match.cycle === state.match.cycle && msg.seq >= state.match.seq);

      if (!shouldUpdate) {
        return state;
      }

      return {
        ...state,
        match: msg.match,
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
  if (!state.match) {
    return {
      ...state,
      match,
      activeCycle: match.cycle,
    };
  }
  const isNewer =
    match.cycle > state.match.cycle ||
    (match.cycle === state.match.cycle && match.seq > state.match.seq) ||
    (match.cycle === state.match.cycle &&
      match.seq === state.match.seq &&
      match.updatedAt !== state.match.updatedAt);
  if (!isNewer) {
    return state;
  }
  return {
    ...state,
    match,
    activeCycle: Math.max(state.activeCycle ?? match.cycle, match.cycle),
  };
}
