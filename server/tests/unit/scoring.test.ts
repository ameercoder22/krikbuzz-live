import { describe, it, expect } from 'vitest';
import {
  applyDelivery,
  computeOpenPrediction,
  computePredictionPoints,
  computeRunRate,
  createFreshCycleState,
  formatOvers,
} from '../../src/services/scoring.js';

function makeInitialMatch() {
  return createFreshCycleState(
    {
      _id: 'demo',
      title: 'Demo Match',
      teamA: 'India',
      teamB: 'Australia',
      seq: 0,
      oldestRetainedSeq: 1,
    },
    1
  );
}

describe('Scoring Engine (pure functions)', () => {
  it('computes oversDisplay and runRate correctly (0 when no legal balls)', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(7)).toBe('1.1');
    expect(computeRunRate(10, 0)).toBe(0);
    expect(computeRunRate(12, 6)).toBe(12);
    expect(computeRunRate(10, 4)).toBe(15);
  });

  it('handles wides and no-balls (runs added, not legal balls)', () => {
    let state = makeInitialMatch();

    const wide = applyDelivery(
      state,
      { batterRuns: 0, extraRuns: 1, extraType: 'wide', wicket: false, wicketKind: null },
      5
    );
    state = wide.nextState;
    expect(wide.ballRecord.legal).toBe(false);
    expect(state.innings1.runs).toBe(1);
    expect(state.innings1.legalBalls).toBe(0);
    expect(state.innings1.oversDisplay).toBe('0.0');
    expect(state.innings1.runRate).toBe(0);
    expect(state.legalBallsInOver).toBe(0);
    expect(state.batterStats[0].balls).toBe(0);

    const noball = applyDelivery(
      state,
      { batterRuns: 4, extraRuns: 1, extraType: 'noball', wicket: false, wicketKind: null },
      5
    );
    state = noball.nextState;
    expect(noball.ballRecord.legal).toBe(false);
    expect(state.innings1.runs).toBe(6);
    expect(state.innings1.legalBalls).toBe(0);
    expect(state.legalBallsInOver).toBe(0);
    expect(state.batterStats[0].runs).toBe(4);
    expect(state.batterStats[0].fours).toBe(1);
    expect(state.batterStats[0].balls).toBe(1);
  });

  it('handles byes and leg-byes (team runs, not batter runs)', () => {
    let state = makeInitialMatch();

    const bye = applyDelivery(
      state,
      { batterRuns: 0, extraRuns: 2, extraType: 'bye', wicket: false, wicketKind: null },
      5
    );
    state = bye.nextState;
    expect(bye.ballRecord.legal).toBe(true);
    expect(state.innings1.runs).toBe(2);
    expect(state.innings1.legalBalls).toBe(1);
    expect(state.batterStats[0].runs).toBe(0);
    expect(state.batterStats[0].balls).toBe(1);

    const legbye = applyDelivery(
      state,
      { batterRuns: 0, extraRuns: 1, extraType: 'legbye', wicket: false, wicketKind: null },
      5
    );
    state = legbye.nextState;
    expect(legbye.ballRecord.legal).toBe(true);
    expect(state.innings1.runs).toBe(3);
    expect(state.innings1.legalBalls).toBe(2);
    expect(state.batterStats[0].runs).toBe(0);
  });

  it('advances match.over to N+1 with legalBallsInOver=0 on the 6th legal ball', () => {
    let state = makeInitialMatch();
    for (let i = 0; i < 6; i++) {
      const res = applyDelivery(
        state,
        { batterRuns: 1, extraRuns: 0, extraType: 'none', wicket: false, wicketKind: null },
        5
      );
      state = res.nextState;
      if (i < 5) {
        expect(res.overEndedForPredictions).toBeNull();
        expect(state.over).toBe(1);
      } else {
        expect(res.overEndedForPredictions).toEqual({
          cycle: 1,
          innings: 1,
          over: 1,
          totalRuns: 6,
        });
        expect(state.over).toBe(2);
        expect(state.legalBallsInOver).toBe(0);
        expect(state.currentOverRuns).toBe(0);
      }
    }
  });

  it('ends innings mid-over on all out (10th wicket) and transitions to innings 2', () => {
    let state = makeInitialMatch();
    for (let i = 0; i < 10; i++) {
      const res = applyDelivery(
        state,
        { batterRuns: 0, extraRuns: 0, extraType: 'none', wicket: true, wicketKind: 'bowled' },
        5
      );
      state = res.nextState;
      if (i === 9) {
        expect(res.overEndedForPredictions).toEqual({
          cycle: 1,
          innings: 1,
          over: 2,
          totalRuns: 0,
        });
        expect(res.inningsEndedForVoid).toEqual({
          cycle: 1,
          innings: 1,
          endedOver: 2,
        });
      }
    }

    expect(state.innings).toBe(2);
    expect(state.over).toBe(1);
    expect(state.legalBallsInOver).toBe(0);
    expect(state.target).toBe(1);
    expect(state.innings1.wickets).toBe(10);
  });

  it('ends innings 1 at innings length cap and rolls over to cycle 2 when target is chased in innings 2', () => {
    let state = makeInitialMatch();

    // Innings 1 with maxOvers = 1: 6 legal balls of 2 runs each = 12 runs, target = 13
    for (let i = 0; i < 6; i++) {
      const res = applyDelivery(
        state,
        { batterRuns: 2, extraRuns: 0, extraType: 'none', wicket: false, wicketKind: null },
        1
      );
      state = res.nextState;
    }

    expect(state.cycle).toBe(1);
    expect(state.innings).toBe(2);
    expect(state.over).toBe(1);
    expect(state.target).toBe(13);

    // Innings 2: chase target 13 with three 6s (18 runs) before over 1 ends -> rolls over to cycle 2
    for (let i = 0; i < 2; i++) {
      const res = applyDelivery(
        state,
        { batterRuns: 6, extraRuns: 0, extraType: 'none', wicket: false, wicketKind: null },
        1
      );
      state = res.nextState;
      expect(state.cycle).toBe(1);
    }

    const winningBall = applyDelivery(
      state,
      { batterRuns: 6, extraRuns: 0, extraType: 'none', wicket: false, wicketKind: null },
      1
    );
    expect(winningBall.inningsEndedForVoid).toEqual({
      cycle: 1,
      innings: 2,
      endedOver: 1,
    });
    expect(winningBall.nextState.cycle).toBe(2);
    expect(winningBall.nextState.innings).toBe(1);
    expect(winningBall.nextState.over).toBe(1);
    expect(winningBall.nextState.seq).toBe(9);
    expect(winningBall.nextState.innings1.runs).toBe(0);
    expect(winningBall.nextState.innings2.runs).toBe(0);
  });

  it('scores prediction buckets: 10 exact, 3 adjacent, 0 otherwise', () => {
    expect(computePredictionPoints('0-5', 3)).toBe(10);
    expect(computePredictionPoints('0-5', 8)).toBe(3);
    expect(computePredictionPoints('0-5', 14)).toBe(0);
    expect(computePredictionPoints('6-10', 0)).toBe(3);
    expect(computePredictionPoints('6-10', 10)).toBe(10);
    expect(computePredictionPoints('11+', 11)).toBe(10);
  });

  it('labels a wide as ballInOver=1 and the replacing legal ball also as ballInOver=1', () => {
    let state = makeInitialMatch();

    const wide = applyDelivery(
      state,
      { batterRuns: 0, extraRuns: 1, extraType: 'wide', wicket: false, wicketKind: null },
      5
    );
    expect(wide.ballRecord.ballInOver).toBe(1);
    expect(wide.ballRecord.legal).toBe(false);
    state = wide.nextState;

    const legalBall = applyDelivery(
      state,
      { batterRuns: 4, extraRuns: 0, extraType: 'none', wicket: false, wicketKind: null },
      5
    );
    expect(legalBall.ballRecord.ballInOver).toBe(1);
    expect(legalBall.ballRecord.legal).toBe(true);
  });

  it('keeps ballInOver in 1..6 for an over with two wides and one no-ball and closes on the 6th legal ball', () => {
    let state = makeInitialMatch();
    const deliveries = [
      { batterRuns: 1, extraRuns: 0, extraType: 'none' as const, wicket: false, wicketKind: null }, // legal 1 -> 1.1
      { batterRuns: 0, extraRuns: 1, extraType: 'wide' as const, wicket: false, wicketKind: null }, // wide -> 1.2
      { batterRuns: 0, extraRuns: 0, extraType: 'none' as const, wicket: false, wicketKind: null }, // legal 2 -> 1.2
      { batterRuns: 1, extraRuns: 1, extraType: 'noball' as const, wicket: false, wicketKind: null }, // noball -> 1.3
      { batterRuns: 2, extraRuns: 0, extraType: 'none' as const, wicket: false, wicketKind: null }, // legal 3 -> 1.3
      { batterRuns: 0, extraRuns: 0, extraType: 'none' as const, wicket: false, wicketKind: null }, // legal 4 -> 1.4
      { batterRuns: 0, extraRuns: 1, extraType: 'wide' as const, wicket: false, wicketKind: null }, // wide -> 1.5
      { batterRuns: 1, extraRuns: 0, extraType: 'none' as const, wicket: false, wicketKind: null }, // legal 5 -> 1.5
      { batterRuns: 4, extraRuns: 0, extraType: 'none' as const, wicket: false, wicketKind: null }, // legal 6 -> 1.6 (over ends)
    ];

    const results = deliveries.map((d) => {
      const res = applyDelivery(state, d, 5);
      state = res.nextState;
      return res;
    });

    expect(results.map((r) => r.ballRecord.ballInOver)).toEqual([1, 2, 2, 3, 3, 4, 5, 5, 6]);
    expect(results.every((r) => r.ballRecord.ballInOver >= 1 && r.ballRecord.ballInOver <= 6)).toBe(true);
    expect(results[7].overEndedForPredictions).toBeNull();
    expect(results[8].overEndedForPredictions).toEqual({
      cycle: 1,
      innings: 1,
      over: 1,
      totalRuns: 12,
    });
    expect(state.over).toBe(2);
    expect(state.legalBallsInOver).toBe(0);
  });

  it('computes openPrediction accurately across start, mid-over, wide-only, boundaries, innings, and cycle change', () => {
    const base = { cycle: 1, innings: 1 as const, over: 1, legalBallsInOver: 0, currentOverRuns: 0 };
    expect(computeOpenPrediction(base, 5)).toEqual({ cycle: 1, innings: 1, over: 1 });

    // Mid-over legal ball locks over 1 and opens over 2
    expect(computeOpenPrediction({ ...base, legalBallsInOver: 1 }, 5)).toEqual({
      cycle: 1,
      innings: 1,
      over: 2,
    });

    // Wide-only delivery (legalBallsInOver=0, currentOverRuns=1) locks over 1
    expect(computeOpenPrediction({ ...base, currentOverRuns: 1 }, 5)).toEqual({
      cycle: 1,
      innings: 1,
      over: 2,
    });

    // Explicit DB ball flag locks even if counters were 0
    expect(computeOpenPrediction(base, 5, true)).toEqual({
      cycle: 1,
      innings: 1,
      over: 2,
    });

    // Over boundary (start of over 2 with no balls bowled) keeps over 2 open
    expect(computeOpenPrediction({ ...base, over: 2 }, 5)).toEqual({
      cycle: 1,
      innings: 1,
      over: 2,
    });

    // Final over of innings 1 before and after first ball
    expect(computeOpenPrediction({ ...base, over: 5 }, 5)).toEqual({
      cycle: 1,
      innings: 1,
      over: 5,
    });
    expect(computeOpenPrediction({ ...base, over: 5, legalBallsInOver: 1 }, 5)).toEqual({
      cycle: 1,
      innings: 2,
      over: 1,
    });

    // Start of innings 2
    expect(computeOpenPrediction({ ...base, innings: 2, over: 1 }, 5)).toEqual({
      cycle: 1,
      innings: 2,
      over: 1,
    });

    // Final over of innings 2 before and after first ball -> rolls forward to cycle+1, innings 1, over 1
    expect(computeOpenPrediction({ ...base, innings: 2, over: 5 }, 5)).toEqual({
      cycle: 1,
      innings: 2,
      over: 5,
    });
    expect(computeOpenPrediction({ ...base, innings: 2, over: 5, legalBallsInOver: 1 }, 5)).toEqual({
      cycle: 2,
      innings: 1,
      over: 1,
    });

    // Start of next cycle
    expect(computeOpenPrediction({ ...base, cycle: 2, innings: 1, over: 1 }, 5)).toEqual({
      cycle: 2,
      innings: 1,
      over: 1,
    });
  });
});
