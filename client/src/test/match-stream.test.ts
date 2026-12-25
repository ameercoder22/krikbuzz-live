import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  applyMatchSnapshot,
  applyWsMessage,
  compareMatchSnapshots,
  createInitialMatchStreamState,
  getReconnectSince,
  mergeCachedMatchSnapshot,
  selectNewerMatchSnapshot,
} from '../lib/matchStream';
import { useMatchSocket, type WebSocketLike } from '../hooks/useMatchSocket';
import type { SerializedBall, SerializedMatch } from '../types/api';

function makeMatch(overrides: Partial<SerializedMatch> = {}): SerializedMatch {
  return {
    id: 'demo',
    title: 'India vs Australia — Live Demo T20',
    status: 'live',
    seq: 10,
    cycle: 1,
    innings: 1,
    over: 2,
    legalBallsInOver: 4,
    currentOverRuns: 9,
    teamA: 'India',
    teamB: 'Australia',
    battingTeam: 'India',
    bowlingTeam: 'Australia',
    innings1: { runs: 15, wickets: 0, legalBalls: 10, oversDisplay: '1.4', runRate: 9 },
    innings2: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
    striker: 'R. Sharma',
    nonStriker: 'V. Kohli',
    bowler: 'M. Starc',
    batterStats: [{ name: 'R. Sharma', runs: 10, balls: 6, fours: 1, sixes: 0, out: false }],
    bowlerStats: [{ name: 'M. Starc', legalBalls: 4, runsConceded: 9, wickets: 0 }],
    target: null,
    oldestRetainedSeq: 1,
    updatedAt: '2026-12-22T08:00:00.000Z',
    ...overrides,
  };
}

function makeBall(overrides: Partial<SerializedBall> = {}): SerializedBall {
  return {
    type: 'ball',
    matchId: 'demo',
    seq: 1,
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    batter: 'R. Sharma',
    bowler: 'M. Starc',
    batterRuns: 1,
    extraRuns: 0,
    extraType: 'none',
    wicket: false,
    wicketKind: null,
    legal: true,
    commentary: null,
    timestamp: '2026-12-22T08:00:00.000Z',
    ...overrides,
  };
}

class FakeWebSocket implements WebSocketLike {
  readyState = 0;
  url: string;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
  }

  emitOpen() {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }

  emitMessage(data: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }));
  }

  emitClose(code = 1006) {
    this.readyState = 3;
    this.onclose?.(new CloseEvent('close', { code }));
  }

  close() {
    this.closed = true;
    this.readyState = 3;
  }
}

describe('matchStream reducer', () => {
  it('deduplicates balls by seq and keeps them in strictly ascending order', () => {
    let state = createInitialMatchStreamState(makeMatch({ seq: 3 }));
    expect(getReconnectSince(state)).toBe(0);

    state = applyWsMessage(state, makeBall({ seq: 1, over: 1, ballInOver: 1 }));
    state = applyWsMessage(state, makeBall({ seq: 1, over: 1, ballInOver: 1, batterRuns: 6 })); // duplicate
    state = applyWsMessage(state, makeBall({ seq: 2, over: 1, ballInOver: 2, batterRuns: 4 }));
    state = applyWsMessage(state, makeBall({ seq: 2, over: 1, ballInOver: 2 })); // duplicate
    state = applyWsMessage(state, makeBall({ seq: 3, over: 1, ballInOver: 3, wicket: true }));

    expect(state.balls.map((b) => b.seq)).toEqual([1, 2, 3]);
    expect(state.balls[0].batterRuns).toBe(1); // original kept
    expect(getReconnectSince(state)).toBe(3);
  });

  it('handles resync followed by retained ball replay without dropping balls', () => {
    let state = createInitialMatchStreamState(makeMatch({ seq: 5 }));
    state = applyWsMessage(state, makeBall({ seq: 1 }));
    state = applyWsMessage(state, makeBall({ seq: 2 }));

    // Server prunes history; oldestRetainedSeq is now 50, match.seq is 52
    state = applyWsMessage(state, {
      type: 'resync',
      matchId: 'demo',
      seq: 52,
      match: makeMatch({ seq: 52, oldestRetainedSeq: 50, cycle: 2 }),
    });

    expect(state.hasResynced).toBe(true);
    expect(state.resyncCount).toBe(1);
    expect(state.balls).toHaveLength(0);
    expect(getReconnectSince(state)).toBe(49);

    // Retained balls 50..52 arrive right after resync
    state = applyWsMessage(state, makeBall({ seq: 50, cycle: 2 }));
    state = applyWsMessage(state, makeBall({ seq: 51, cycle: 2 }));
    state = applyWsMessage(state, makeBall({ seq: 52, cycle: 2 }));

    expect(state.balls.map((b) => b.seq)).toEqual([50, 51, 52]);
    expect(getReconnectSince(state)).toBe(52);
  });

  it('updates commentary in place without adding a duplicate ball', () => {
    let state = createInitialMatchStreamState(makeMatch({ seq: 1 }));
    state = applyWsMessage(state, makeBall({ seq: 1, commentary: null }));
    state = applyWsMessage(state, {
      type: 'commentary',
      matchId: 'demo',
      seq: 1,
      commentary: 'Crisp drive through cover.',
    });

    expect(state.balls).toHaveLength(1);
    expect(state.balls[0].commentary).toBe('Crisp drive through cover.');
  });

  it('does not roll back score snapshot to an older seq within the same cycle', () => {
    let state = createInitialMatchStreamState(
      makeMatch({
        seq: 10,
        innings1: { runs: 25, wickets: 1, legalBalls: 10, oversDisplay: '1.4', runRate: 15 },
      })
    );

    state = applyWsMessage(state, {
      type: 'score',
      matchId: 'demo',
      seq: 8,
      match: makeMatch({
        seq: 8,
        innings1: { runs: 18, wickets: 0, legalBalls: 8, oversDisplay: '1.2', runRate: 13.5 },
      }),
    });

    expect(state.match?.seq).toBe(10);
    expect(state.match?.innings1.runs).toBe(25);
  });

  it('resets visible ball list on cycle rollover while preserving monotonic seq', () => {
    let state = createInitialMatchStreamState(makeMatch({ seq: 60, cycle: 1 }));
    state = applyWsMessage(state, makeBall({ seq: 60, cycle: 1 }));
    state = applyWsMessage(state, makeBall({ seq: 61, cycle: 2, innings: 1, over: 1, ballInOver: 1 }));

    expect(state.activeCycle).toBe(2);
    expect(state.balls.map((b) => b.seq)).toEqual([61]);
    expect(getReconnectSince(state)).toBe(61);
  });

  it('keeps scoreSeq separate from lastBallSeq so replay catch-up updates the scoreboard', () => {
    let state = createInitialMatchStreamState(
      makeMatch({
        seq: 10,
        innings1: { runs: 10, wickets: 0, legalBalls: 10, oversDisplay: '1.4', runRate: 6 },
      })
    );
    expect(state.scoreSeq).toBe(10);
    expect(state.lastBallSeq).toBe(0);

    // Replaying balls 11..15 advances lastBallSeq WITHOUT advancing match.seq/scoreSeq
    for (let s = 11; s <= 15; s++) {
      state = applyWsMessage(state, makeBall({ seq: s }));
    }
    expect(state.lastBallSeq).toBe(15);
    expect(state.scoreSeq).toBe(10);
    expect(state.match?.seq).toBe(10);
    expect(state.match?.innings1.runs).toBe(10);

    // Authoritative score snapshot at seq 14 (<= lastBallSeq=15) MUST still update the scoreboard
    state = applyWsMessage(state, {
      type: 'score',
      matchId: 'demo',
      seq: 14,
      match: makeMatch({
        seq: 14,
        innings1: { runs: 21, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 9 },
      }),
    });
    expect(state.scoreSeq).toBe(14);
    expect(state.match?.seq).toBe(14);
    expect(state.match?.innings1.runs).toBe(21);

    // Final 'live' boundary snapshot at seq 15 brings scoreboard fully current
    state = applyWsMessage(state, {
      type: 'live',
      matchId: 'demo',
      seq: 15,
      match: makeMatch({
        seq: 15,
        innings1: { runs: 25, wickets: 1, legalBalls: 15, oversDisplay: '2.3', runRate: 10 },
      }),
    });
    expect(state.scoreSeq).toBe(15);
    expect(state.match?.seq).toBe(15);
    expect(state.match?.innings1.runs).toBe(25);
  });

  it('ignores delayed older-cycle resync without overwriting scoreboard or wiping active-cycle balls', () => {
    let state = createInitialMatchStreamState(
      makeMatch({
        cycle: 3,
        seq: 40,
        oldestRetainedSeq: 35,
        innings1: { runs: 55, wickets: 2, legalBalls: 20, oversDisplay: '3.2', runRate: 16.5 },
      })
    );
    state = applyWsMessage(state, makeBall({ seq: 39, cycle: 3 }));
    state = applyWsMessage(state, makeBall({ seq: 40, cycle: 3 }));

    const next = applyWsMessage(state, {
      type: 'resync',
      matchId: 'demo',
      seq: 30,
      reason: 'pruned',
      match: makeMatch({
        cycle: 2,
        seq: 30,
        oldestRetainedSeq: 1,
        innings1: { runs: 10, wickets: 0, legalBalls: 6, oversDisplay: '1.0', runRate: 10 },
      }),
    });

    expect(next).toBe(state);
    expect(next.match?.cycle).toBe(3);
    expect(next.match?.seq).toBe(40);
    expect(next.match?.innings1.runs).toBe(55);
    expect(next.balls.map((b) => b.seq)).toEqual([39, 40]);
  });

  it('does not overwrite a newer scoreboard on delayed older-sequence resync while preserving history recovery', () => {
    let state = createInitialMatchStreamState(
      makeMatch({
        cycle: 2,
        seq: 15,
        oldestRetainedSeq: 1,
        innings1: { runs: 32, wickets: 1, legalBalls: 15, oversDisplay: '2.3', runRate: 12.8 },
      })
    );
    state = applyWsMessage(state, makeBall({ seq: 15, cycle: 2 }));

    const next = applyWsMessage(state, {
      type: 'resync',
      matchId: 'demo',
      seq: 10,
      reason: 'gap',
      match: makeMatch({
        cycle: 2,
        seq: 10,
        oldestRetainedSeq: 5,
        innings1: { runs: 14, wickets: 0, legalBalls: 10, oversDisplay: '1.4', runRate: 8.4 },
      }),
    });

    expect(next.match?.seq).toBe(15);
    expect(next.scoreSeq).toBe(15);
    expect(next.match?.innings1.runs).toBe(32);
    expect(next.hasResynced).toBe(true);
    expect(next.historyStatus).toBe('incomplete');
    expect(next.historyGapFromSeq).toBe(5);
    expect(next.historyGapToSeq).toBe(15);
    expect(next.lastBallSeq).toBe(4);
  });

  it('preserves intentional seq=0 reset and explicit server ahead rollback, but rejects stale seq=0 timestamp', () => {
    const newer = makeMatch({
      cycle: 2,
      seq: 25,
      updatedAt: '2026-12-22T09:00:00.000Z',
    });
    let state = createInitialMatchStreamState(newer);
    state = applyWsMessage(state, makeBall({ seq: 25, cycle: 2 }));

    // Stale seq=0 resync with strictly older timestamp is rejected
    const staleReset = applyWsMessage(state, {
      type: 'resync',
      matchId: 'demo',
      seq: 0,
      match: makeMatch({
        cycle: 1,
        seq: 0,
        oldestRetainedSeq: 1,
        updatedAt: '2026-12-22T08:00:00.000Z',
      }),
    });
    expect(staleReset).toBe(state);

    // Valid intentional reset to seq=0 with newer timestamp is accepted
    const validReset = applyWsMessage(state, {
      type: 'resync',
      matchId: 'demo',
      seq: 0,
      match: makeMatch({
        cycle: 1,
        seq: 0,
        oldestRetainedSeq: 1,
        updatedAt: '2026-12-22T09:05:00.000Z',
      }),
    });
    expect(validReset.match?.seq).toBe(0);
    expect(validReset.match?.cycle).toBe(1);
    expect(validReset.balls).toEqual([]);
    expect(validReset.historyStatus).toBe('complete');

    // Explicit server rollback (reason: 'ahead') is accepted even with older cycle/seq
    const aheadRollback = applyWsMessage(state, {
      type: 'resync',
      matchId: 'demo',
      seq: 12,
      reason: 'ahead',
      match: makeMatch({
        cycle: 1,
        seq: 12,
        oldestRetainedSeq: 1,
        updatedAt: '2026-12-22T09:01:00.000Z',
      }),
    });
    expect(aheadRollback.match?.seq).toBe(12);
    expect(aheadRollback.match?.cycle).toBe(1);
    expect(aheadRollback.activeCycle).toBe(1);
  });

  it('applies unified timestamp ordering for equal cycle & seq across score, live, resync, and external snapshots', () => {
    const base = makeMatch({
      cycle: 2,
      seq: 10,
      updatedAt: '2026-12-22T08:10:00.000Z',
      innings1: { runs: 20, wickets: 1, legalBalls: 10, oversDisplay: '1.4', runRate: 12 },
    });
    const olderTs = makeMatch({
      ...base,
      updatedAt: '2026-12-22T08:09:00.000Z',
      innings1: { runs: 15, wickets: 0, legalBalls: 10, oversDisplay: '1.4', runRate: 9 },
    });
    const equalTs = makeMatch({
      ...base,
      updatedAt: '2026-12-22T08:10:00.000Z',
      innings1: { runs: 21, wickets: 1, legalBalls: 10, oversDisplay: '1.4', runRate: 12.6 },
    });
    const absentTs = makeMatch({
      ...base,
      updatedAt: '',
      innings1: { runs: 22, wickets: 1, legalBalls: 10, oversDisplay: '1.4', runRate: 13.2 },
    });
    const newerTs = makeMatch({
      ...base,
      updatedAt: '2026-12-22T08:11:00.000Z',
      innings1: { runs: 24, wickets: 1, legalBalls: 10, oversDisplay: '1.4', runRate: 14.4 },
    });

    expect(compareMatchSnapshots(olderTs, base)).toBe(-1);
    expect(compareMatchSnapshots(equalTs, base)).toBe(0);
    expect(compareMatchSnapshots(absentTs, base)).toBe(0);
    expect(compareMatchSnapshots(newerTs, base)).toBe(1);
    expect(selectNewerMatchSnapshot(base, olderTs)).toBe(base);
    expect(selectNewerMatchSnapshot(base, equalTs)).toBe(equalTs);
    expect(selectNewerMatchSnapshot(base, absentTs)).toBe(absentTs);
    expect(selectNewerMatchSnapshot(base, newerTs)).toBe(newerTs);

    const state = createInitialMatchStreamState(base);

    // Reject stale timestamp across score, live, resync, and applyMatchSnapshot
    expect(
      applyWsMessage(state, { type: 'score', matchId: 'demo', seq: 10, match: olderTs }).match
    ).toBe(base);
    expect(
      applyWsMessage(state, { type: 'live', matchId: 'demo', seq: 10, match: olderTs }).match
    ).toBe(base);
    expect(
      applyWsMessage(state, { type: 'resync', matchId: 'demo', seq: 10, match: olderTs }).match
    ).toBe(base);
    expect(applyMatchSnapshot(state, olderTs).match).toBe(base);

    // Accept equal, absent, and newer timestamps
    expect(
      applyWsMessage(state, { type: 'score', matchId: 'demo', seq: 10, match: equalTs }).match
    ).toBe(equalTs);
    expect(
      applyWsMessage(state, { type: 'live', matchId: 'demo', seq: 10, match: absentTs }).match
    ).toBe(absentTs);
    expect(
      applyWsMessage(state, { type: 'resync', matchId: 'demo', seq: 10, match: newerTs }).match
    ).toBe(newerTs);
    expect(applyMatchSnapshot(state, newerTs).match).toBe(newerTs);
    expect(applyMatchSnapshot(state, equalTs).match).toBe(equalTs);
    expect(applyMatchSnapshot(state, absentTs).match).toBe(absentTs);
  });

  it('clears balls, seenSeqs, cursor, and recovery gap on intentional reset in applyMatchSnapshot and accepts next cycle delivery', () => {
    const oldMatch = makeMatch({
      cycle: 2,
      seq: 15,
      oldestRetainedSeq: 1,
      updatedAt: '2026-12-22T09:00:00.000Z',
    });
    let state = createInitialMatchStreamState(oldMatch);
    state = applyWsMessage(state, {
      type: 'resync',
      matchId: 'demo',
      seq: 15,
      match: oldMatch,
    });
    state = applyWsMessage(state, makeBall({ seq: 14, cycle: 2 }));
    state = applyWsMessage(state, makeBall({ seq: 15, cycle: 2 }));
    expect(state.balls.map((b) => b.seq)).toEqual([14, 15]);
    expect(state.historyStatus).toBe('incomplete');
    expect(state.historyGapFromSeq).toBe(1);
    const prevResyncCount = state.resyncCount;

    const resetMatch = makeMatch({
      cycle: 1,
      seq: 0,
      oldestRetainedSeq: 1,
      updatedAt: '2026-12-22T09:05:00.000Z',
    });
    const afterReset = applyMatchSnapshot(state, resetMatch);
    expect(afterReset.match).toBe(resetMatch);
    expect(afterReset.balls).toEqual([]);
    expect(afterReset.seenSeqs.size).toBe(0);
    expect(afterReset.lastBallSeq).toBe(0);
    expect(afterReset.activeCycle).toBe(1);
    expect(afterReset.rollbackEpoch).toBe(1);
    expect(afterReset.resyncCount).toBe(prevResyncCount + 1);
    expect(afterReset.historyStatus).toBe('complete');
    expect(afterReset.historyGapFromSeq).toBeNull();
    expect(afterReset.historyGapToSeq).toBeNull();
    expect(afterReset.historyTruncatedBeforeSeq).toBeNull();

    // New delivery seq 1 in the reset cycle must be accepted immediately
    const afterNewBall = applyWsMessage(afterReset, makeBall({ seq: 1, cycle: 1 }));
    expect(afterNewBall.balls.map((b) => b.seq)).toEqual([1]);
    expect(afterNewBall.lastBallSeq).toBe(1);
    expect(afterNewBall.activeCycle).toBe(1);
  });
});

describe('useMatchSocket reconnect & replay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('stays replaying until server sends live boundary, then reconnects with since=<lastBallSeq>', () => {
    const sockets: FakeWebSocket[] = [];
    const factory = (url: string) => {
      const ws = new FakeWebSocket(url);
      sockets.push(ws);
      return ws;
    };

    const { result } = renderHook(() =>
      useMatchSocket({
        matchId: 'demo',
        initialMatch: makeMatch({ seq: 2 }),
        wsFactory: factory,
        buildUrl: (id, since) => `ws://test/ws?matchId=${id}&since=${since}`,
      })
    );

    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe('ws://test/ws?matchId=demo&since=0');

    act(() => {
      sockets[0].emitOpen();
      sockets[0].emitMessage(makeBall({ seq: 1 }));
      sockets[0].emitMessage(makeBall({ seq: 2 }));
      // Advance well past the old 150ms heuristic — must STILL be 'replaying'
      vi.advanceTimersByTime(1000);
    });

    expect(result.current.connectionStatus).toBe('replaying');
    expect(result.current.stream.balls.map((b) => b.seq)).toEqual([1, 2]);

    act(() => {
      sockets[0].emitMessage({
        type: 'live',
        matchId: 'demo',
        seq: 2,
        match: makeMatch({ seq: 2 }),
      });
    });

    expect(result.current.connectionStatus).toBe('live');

    // Drop connection (simulating rolling deploy 1001 or network loss)
    act(() => {
      sockets[0].emitClose(1001);
    });
    expect(result.current.connectionStatus).toBe('reconnecting');

    // Backoff fires after 1000 ms
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(sockets).toHaveLength(2);
    expect(sockets[1].url).toBe('ws://test/ws?matchId=demo&since=2');

    // Server replays seq 2 (duplicate) and missed seq 3, 4; still replaying until 'live'
    act(() => {
      sockets[1].emitOpen();
      sockets[1].emitMessage(makeBall({ seq: 2 }));
      sockets[1].emitMessage(makeBall({ seq: 3 }));
      sockets[1].emitMessage(makeBall({ seq: 4 }));
      vi.advanceTimersByTime(1000);
    });

    expect(result.current.connectionStatus).toBe('replaying');
    expect(result.current.stream.balls.map((b) => b.seq)).toEqual([1, 2, 3, 4]);
    expect(result.current.stream.lastBallSeq).toBe(4);
    // Scoreboard has NOT been prematurely mutated by ball deliveries
    expect(result.current.stream.scoreSeq).toBe(2);

    // Server sends explicit 'live' completion boundary with authoritative seq=4 snapshot
    act(() => {
      sockets[1].emitMessage({
        type: 'live',
        matchId: 'demo',
        seq: 4,
        match: makeMatch({
          seq: 4,
          innings1: { runs: 19, wickets: 0, legalBalls: 12, oversDisplay: '2.0', runRate: 9.5 },
        }),
      });
    });

    expect(result.current.connectionStatus).toBe('live');
    expect(result.current.stream.scoreSeq).toBe(4);
    expect(result.current.stream.match?.innings1.runs).toBe(19);
  });

  it('recovers retained ball history via REST after overflow resync without advancing cursor over gaps', async () => {
    vi.useRealTimers();
    const sockets: FakeWebSocket[] = [];
    const fetchBalls = vi.fn(async () => ({
      balls: Array.from({ length: 10 }, (_, i) => makeBall({ seq: i + 1, ballInOver: i + 1 })),
    }));

    const { result } = renderHook(() =>
      useMatchSocket({
        matchId: 'demo',
        initialMatch: makeMatch({ seq: 2, oldestRetainedSeq: 1 }),
        wsFactory: (url) => {
          const ws = new FakeWebSocket(url);
          sockets.push(ws);
          return ws;
        },
        buildUrl: (id, since) => `ws://test/ws?matchId=${id}&since=${since}`,
        fetchBalls,
      })
    );

    // Simulate overflow resync(seq=10, oldest=1), then live ball 11 and live boundary 11
    act(() => {
      sockets[0].emitOpen();
      sockets[0].emitMessage({
        type: 'resync',
        matchId: 'demo',
        seq: 10,
        match: makeMatch({ seq: 10, oldestRetainedSeq: 1 }),
      });
      sockets[0].emitMessage(makeBall({ seq: 11, ballInOver: 5 }));
    });

    // Cursor MUST NOT jump past unrecovered deliveries 1..10
    expect(result.current.stream.lastBallSeq).toBe(0);
    expect(result.current.stream.historyStatus).toBe('incomplete');
    expect(result.current.stream.balls.map((b) => b.seq)).toEqual([11]);
    expect(fetchBalls).not.toHaveBeenCalled();

    // Reaching LIVE triggers automatic recovery from since=0
    await act(async () => {
      sockets[0].emitMessage({
        type: 'live',
        matchId: 'demo',
        seq: 11,
        match: makeMatch({ seq: 11, oldestRetainedSeq: 1 }),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchBalls).toHaveBeenCalledTimes(1);
    expect(fetchBalls).toHaveBeenCalledWith('demo', 0, expect.any(AbortSignal));
    expect(result.current.stream.balls.map((b) => b.seq)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
    ]);
    expect(result.current.stream.lastBallSeq).toBe(11);
    expect(result.current.stream.historyStatus).toBe('complete');
  });

  it('marks history truncated when server reports retained history is no longer available', async () => {
    vi.useRealTimers();
    const sockets: FakeWebSocket[] = [];
    const fetchBalls = vi.fn(async () => ({
      balls: [],
      truncated: true,
      oldestRetainedSeq: 11,
    }));

    const { result } = renderHook(() =>
      useMatchSocket({
        matchId: 'demo',
        initialMatch: makeMatch({ seq: 10, oldestRetainedSeq: 1 }),
        wsFactory: (url) => {
          const ws = new FakeWebSocket(url);
          sockets.push(ws);
          return ws;
        },
        buildUrl: (id, since) => `ws://test/ws?matchId=${id}&since=${since}`,
        fetchBalls,
      })
    );

    await act(async () => {
      sockets[0].emitOpen();
      sockets[0].emitMessage({
        type: 'resync',
        matchId: 'demo',
        seq: 10,
        match: makeMatch({ seq: 10, oldestRetainedSeq: 1 }),
      });
      sockets[0].emitMessage({
        type: 'live',
        matchId: 'demo',
        seq: 10,
        match: makeMatch({ seq: 10, oldestRetainedSeq: 1 }),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchBalls).toHaveBeenCalledTimes(1);
    expect(result.current.stream.historyStatus).toBe('truncated');
    expect(result.current.stream.historyTruncatedBeforeSeq).toBe(11);
    expect(result.current.stream.balls).toHaveLength(0);
    expect(result.current.stream.lastBallSeq).toBe(10);
  });

  it('keeps cursor unadvanced on recovery fetch failure and supports manual retryHistoryRecovery', async () => {
    vi.useRealTimers();
    const sockets: FakeWebSocket[] = [];
    const fetchBalls = vi
      .fn()
      .mockRejectedValueOnce(new Error('Network offline'))
      .mockResolvedValueOnce({
        balls: [makeBall({ seq: 1 }), makeBall({ seq: 2 }), makeBall({ seq: 3 })],
      });

    const { result } = renderHook(() =>
      useMatchSocket({
        matchId: 'demo',
        initialMatch: makeMatch({ seq: 3, oldestRetainedSeq: 1 }),
        wsFactory: (url) => {
          const ws = new FakeWebSocket(url);
          sockets.push(ws);
          return ws;
        },
        buildUrl: (id, since) => `ws://test/ws?matchId=${id}&since=${since}`,
        fetchBalls,
      })
    );

    await act(async () => {
      sockets[0].emitOpen();
      sockets[0].emitMessage({
        type: 'resync',
        matchId: 'demo',
        seq: 3,
        match: makeMatch({ seq: 3, oldestRetainedSeq: 1 }),
      });
      sockets[0].emitMessage({
        type: 'live',
        matchId: 'demo',
        seq: 3,
        match: makeMatch({ seq: 3, oldestRetainedSeq: 1 }),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchBalls).toHaveBeenCalledTimes(1);
    expect(result.current.stream.lastBallSeq).toBe(0);
    expect(getReconnectSince(result.current.stream)).toBe(0);
    expect(result.current.stream.historyStatus).toBe('incomplete');

    // Manual retry succeeds
    await act(async () => {
      result.current.retryHistoryRecovery();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchBalls).toHaveBeenCalledTimes(2);
    expect(result.current.stream.lastBallSeq).toBe(3);
    expect(result.current.stream.balls.map((b) => b.seq)).toEqual([1, 2, 3]);
    expect(result.current.stream.historyStatus).toBe('complete');
  });

  it('preserves available deliveries and uses recoveryFromSeq on an internal-gap recovery response', async () => {
    vi.useRealTimers();
    const sockets: FakeWebSocket[] = [];
    const fetchBalls = vi.fn(async () => ({
      balls: [
        makeBall({ seq: 11, ballInOver: 1 }),
        makeBall({ seq: 12, ballInOver: 2 }),
        makeBall({ seq: 14, ballInOver: 4 }),
        makeBall({ seq: 15, ballInOver: 5 }),
      ],
      truncated: true,
      oldestRetainedSeq: 11,
      recoveryFromSeq: 14,
    }));

    const { result } = renderHook(() =>
      useMatchSocket({
        matchId: 'demo',
        initialMatch: makeMatch({ seq: 15, oldestRetainedSeq: 11 }),
        wsFactory: (url) => {
          const ws = new FakeWebSocket(url);
          sockets.push(ws);
          return ws;
        },
        buildUrl: (id, since) => `ws://test/ws?matchId=${id}&since=${since}`,
        fetchBalls,
      })
    );

    await act(async () => {
      sockets[0].emitOpen();
      sockets[0].emitMessage({
        type: 'resync',
        matchId: 'demo',
        seq: 15,
        match: makeMatch({ seq: 15, oldestRetainedSeq: 11 }),
      });
      sockets[0].emitMessage({
        type: 'live',
        matchId: 'demo',
        seq: 15,
        match: makeMatch({ seq: 15, oldestRetainedSeq: 11 }),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchBalls).toHaveBeenCalledTimes(1);
    expect(fetchBalls).toHaveBeenCalledWith('demo', 10, expect.any(AbortSignal));
    expect(result.current.stream.balls.map((b) => b.seq)).toEqual([11, 12, 14, 15]);
    expect(result.current.stream.historyStatus).toBe('truncated');
    expect(result.current.stream.historyTruncatedBeforeSeq).toBe(14);
    expect(result.current.stream.lastBallSeq).toBe(15);
  });

  it('preserves available deliveries and advances cursor to match.seq on a trailing-gap recovery response', async () => {
    vi.useRealTimers();
    const sockets: FakeWebSocket[] = [];
    const fetchBalls = vi.fn(async () => ({
      balls: [
        makeBall({ seq: 11, ballInOver: 1 }),
        makeBall({ seq: 12, ballInOver: 2 }),
      ],
      truncated: true,
      oldestRetainedSeq: 11,
      recoveryFromSeq: 16,
    }));

    const { result } = renderHook(() =>
      useMatchSocket({
        matchId: 'demo',
        initialMatch: makeMatch({ seq: 15, oldestRetainedSeq: 11 }),
        wsFactory: (url) => {
          const ws = new FakeWebSocket(url);
          sockets.push(ws);
          return ws;
        },
        buildUrl: (id, since) => `ws://test/ws?matchId=${id}&since=${since}`,
        fetchBalls,
      })
    );

    await act(async () => {
      sockets[0].emitOpen();
      sockets[0].emitMessage({
        type: 'resync',
        matchId: 'demo',
        seq: 15,
        match: makeMatch({ seq: 15, oldestRetainedSeq: 11 }),
      });
      sockets[0].emitMessage({
        type: 'live',
        matchId: 'demo',
        seq: 15,
        match: makeMatch({ seq: 15, oldestRetainedSeq: 11 }),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchBalls).toHaveBeenCalledTimes(1);
    expect(fetchBalls).toHaveBeenCalledWith('demo', 10, expect.any(AbortSignal));
    expect(result.current.stream.balls.map((b) => b.seq)).toEqual([11, 12]);
    expect(result.current.stream.historyStatus).toBe('truncated');
    expect(result.current.stream.historyTruncatedBeforeSeq).toBe(16);
    expect(result.current.stream.lastBallSeq).toBe(15);
  });

  it('ignores delayed history-recovery response after an intentional reset via applyExternalSnapshot', async () => {
    vi.useRealTimers();
    const sockets: FakeWebSocket[] = [];
    let resolveBalls!: (res: { balls: SerializedBall[] }) => void;
    const fetchBalls = vi.fn(
      () =>
        new Promise<{ balls: SerializedBall[] }>((resolve) => {
          resolveBalls = resolve;
        })
    );

    const oldMatch = makeMatch({
      cycle: 2,
      seq: 10,
      oldestRetainedSeq: 1,
      updatedAt: '2026-12-22T09:00:00.000Z',
    });

    const { result } = renderHook(() =>
      useMatchSocket({
        matchId: 'demo',
        initialMatch: oldMatch,
        wsFactory: (url) => {
          const ws = new FakeWebSocket(url);
          sockets.push(ws);
          return ws;
        },
        buildUrl: (id, since) => `ws://test/ws?matchId=${id}&since=${since}`,
        fetchBalls,
      })
    );

    act(() => {
      sockets[0].emitOpen();
      sockets[0].emitMessage({
        type: 'resync',
        matchId: 'demo',
        seq: 10,
        match: oldMatch,
      });
      sockets[0].emitMessage({
        type: 'live',
        matchId: 'demo',
        seq: 10,
        match: oldMatch,
      });
    });

    expect(fetchBalls).toHaveBeenCalledTimes(1);

    // Apply intentional reset BEFORE the old cycle-2 recovery request settles
    const resetMatch = makeMatch({
      cycle: 1,
      seq: 0,
      oldestRetainedSeq: 1,
      updatedAt: '2026-12-22T09:05:00.000Z',
    });
    act(() => {
      result.current.applyExternalSnapshot(resetMatch);
    });

    // Now resolve the stale cycle-2 recovery response
    await act(async () => {
      resolveBalls({
        balls: Array.from({ length: 10 }, (_, i) =>
          makeBall({ seq: i + 1, cycle: 2, ballInOver: i + 1 })
        ),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.stream.balls).toEqual([]);
    expect(result.current.stream.lastBallSeq).toBe(0);
    expect(result.current.stream.activeCycle).toBe(1);
    expect(result.current.stream.rollbackEpoch).toBe(1);
    expect(result.current.stream.historyStatus).toBe('complete');

    // Next delivery in the reset cycle is accepted cleanly
    act(() => {
      sockets[0].emitMessage(makeBall({ seq: 1, cycle: 1 }));
    });
    expect(result.current.stream.balls.map((b) => b.seq)).toEqual([1]);
    expect(result.current.stream.lastBallSeq).toBe(1);
  });

  it('guards applyMatchSnapshot with expectedRollbackEpoch and keepExistingOnEqual', () => {
    const preReset = makeMatch({
      cycle: 2,
      seq: 25,
      updatedAt: '2026-12-22T09:00:00.000Z',
      innings1: { runs: 42, wickets: 2, legalBalls: 25, oversDisplay: '4.1', runRate: 10.08 },
    });
    const resetSnap = makeMatch({
      cycle: 1,
      seq: 0,
      oldestRetainedSeq: 1,
      updatedAt: '2026-12-22T09:05:00.000Z',
      innings1: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
    });
    const postReset = makeMatch({
      cycle: 1,
      seq: 2,
      oldestRetainedSeq: 1,
      updatedAt: '2026-12-22T09:06:00.000Z',
      innings1: { runs: 6, wickets: 0, legalBalls: 2, oversDisplay: '0.2', runRate: 18 },
    });

    const initial = createInitialMatchStreamState(preReset);
    const afterReset = applyMatchSnapshot(initial, resetSnap, {
      expectedRollbackEpoch: initial.rollbackEpoch,
    });
    expect(afterReset.rollbackEpoch).toBe(1);
    expect(afterReset.match).toBe(resetSnap);

    // Stale pre-reset completion carrying a higher pre-reset cycle/seq MUST be rejected
    const staleAttempt = applyMatchSnapshot(afterReset, preReset, {
      expectedRollbackEpoch: initial.rollbackEpoch,
    });
    expect(staleAttempt).toBe(afterReset);
    expect(staleAttempt.match).toBe(resetSnap);

    // Genuinely post-reset completion at the current rollbackEpoch IS accepted
    const acceptedPostReset = applyMatchSnapshot(afterReset, postReset, {
      expectedRollbackEpoch: afterReset.rollbackEpoch,
    });
    expect(acceptedPostReset.match).toBe(postReset);

    // keepExistingOnEqual preserves existing snapshot on equal-version tie, while accepting strictly newer
    const equalDiffContent = makeMatch({
      ...postReset,
      innings1: { runs: 99, wickets: 5, legalBalls: 2, oversDisplay: '0.2', runRate: 297 },
    });
    expect(
      applyMatchSnapshot(acceptedPostReset, equalDiffContent, {
        expectedRollbackEpoch: acceptedPostReset.rollbackEpoch,
        keepExistingOnEqual: true,
      })
    ).toBe(acceptedPostReset);

    const strictlyNewer = makeMatch({
      ...postReset,
      seq: 3,
      updatedAt: '2026-12-22T09:07:00.000Z',
      innings1: { runs: 10, wickets: 0, legalBalls: 3, oversDisplay: '0.3', runRate: 20 },
    });
    expect(
      applyMatchSnapshot(acceptedPostReset, strictlyNewer, {
        expectedRollbackEpoch: acceptedPostReset.rollbackEpoch,
        keepExistingOnEqual: true,
      }).match
    ).toBe(strictlyNewer);

    // mergeCachedMatchSnapshot also honors reset generations
    expect(
      mergeCachedMatchSnapshot(resetSnap, preReset, {
        currentResetGeneration: 1,
        expectedResetGeneration: 0,
      })
    ).toBe(resetSnap);
    expect(
      mergeCachedMatchSnapshot(resetSnap, postReset, {
        currentResetGeneration: 1,
        expectedResetGeneration: 1,
      })
    ).toBe(postReset);
  });

  it('stores live WS leaderboard entries, increments leaderboardVersion, and preserves leaderboard across resync', () => {
    let state = createInitialMatchStreamState(makeMatch({ seq: 6 }));
    expect(state.leaderboard).toBeNull();
    expect(state.leaderboardVersion).toBe(0);

    const entries = [
      { rank: 1, userId: 'u1', name: 'Alice', points: 10, correct: 1, total: 1 },
      { rank: 2, userId: 'u2', name: 'Bob', points: 3, correct: 0, total: 1 },
    ];
    state = applyWsMessage(state, {
      type: 'leaderboard',
      matchId: 'demo',
      cycle: 1,
      entries,
    });
    expect(state.leaderboard).toEqual(entries);
    expect(state.leaderboardVersion).toBe(1);

    // Resync must preserve existing leaderboard state while incrementing resyncCount
    state = applyWsMessage(state, {
      type: 'resync',
      matchId: 'demo',
      seq: 10,
      match: makeMatch({ seq: 10, oldestRetainedSeq: 1 }),
    });
    expect(state.resyncCount).toBe(1);
    expect(state.leaderboard).toEqual(entries);
    expect(state.leaderboardVersion).toBe(1);
  });
});
