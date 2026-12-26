import type { BatterStat, BowlerStat, IMatch, InningsScore, MatchStatus } from '../models/Match.js';
import type { ExtraType } from '../models/Ball.js';
import type { PredictionBucket } from '../models/Prediction.js';

export const TEAM_A_BATTERS = [
  'R. Sharma',
  'S. Gill',
  'V. Kohli',
  'S. Yadav',
  'R. Pant',
  'H. Pandya',
  'R. Jadeja',
  'A. Patel',
  'K. Yadav',
  'J. Bumrah',
  'M. Siraj',
];

export const TEAM_A_BOWLERS = ['J. Bumrah', 'M. Siraj', 'H. Pandya', 'R. Jadeja', 'K. Yadav'];

export const TEAM_B_BATTERS = [
  'T. Head',
  'M. Marsh',
  'S. Smith',
  'G. Maxwell',
  'M. Stoinis',
  'T. David',
  'M. Wade',
  'P. Cummins',
  'M. Starc',
  'A. Zampa',
  'J. Hazlewood',
];

export const TEAM_B_BOWLERS = ['M. Starc', 'J. Hazlewood', 'P. Cummins', 'A. Zampa', 'G. Maxwell'];

export interface DeliveryInput {
  batterRuns: number;
  extraRuns: number;
  extraType: ExtraType;
  wicket: boolean;
  wicketKind: string | null;
}

export interface MatchSnapshot {
  _id: string;
  title: string;
  status: MatchStatus;
  seq: number;
  cycle: number;
  innings: 1 | 2;
  over: number;
  legalBallsInOver: number;
  currentOverRuns: number;
  teamA: string;
  teamB: string;
  battingTeam: string;
  bowlingTeam: string;
  innings1: InningsScore;
  innings2: InningsScore;
  striker: string;
  nonStriker: string;
  bowler: string;
  batterStats: BatterStat[];
  bowlerStats: BowlerStat[];
  target: number | null;
  oldestRetainedSeq: number;
}

export interface ApplyBallResult {
  nextState: MatchSnapshot;
  ballRecord: {
    matchId: string;
    seq: number;
    cycle: number;
    innings: 1 | 2;
    over: number;
    ballInOver: number;
    batter: string;
    bowler: string;
    batterRuns: number;
    extraRuns: number;
    extraType: ExtraType;
    wicket: boolean;
    wicketKind: string | null;
    legal: boolean;
  };
  overEndedForPredictions: {
    cycle: number;
    innings: 1 | 2;
    over: number;
    totalRuns: number;
  } | null;
  inningsEndedForVoid: {
    cycle: number;
    innings: 1 | 2;
    endedOver: number;
  } | null;
}

export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function computeRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function isLegalDelivery(extraType: ExtraType): boolean {
  return extraType !== 'wide' && extraType !== 'noball';
}

export function getBucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

const BUCKETS: PredictionBucket[] = ['0-5', '6-10', '11+'];

export function computePredictionPoints(predicted: PredictionBucket, actualRuns: number): number {
  const actual = getBucketForRuns(actualRuns);
  const diff = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

export interface OpenPredictionWindow {
  cycle: number;
  innings: 1 | 2;
  over: number;
}

export function computeOpenPrediction(
  state: Pick<IMatch, 'cycle' | 'innings' | 'over' | 'legalBallsInOver' | 'currentOverRuns'>,
  maxOvers: number,
  hasBallInCurrentOver?: boolean
): OpenPredictionWindow {
  const ballBowled =
    hasBallInCurrentOver ?? (state.legalBallsInOver > 0 || state.currentOverRuns > 0);
  if (!ballBowled) {
    return {
      cycle: state.cycle,
      innings: state.innings,
      over: state.over,
    };
  }
  if (state.over < maxOvers) {
    return {
      cycle: state.cycle,
      innings: state.innings,
      over: state.over + 1,
    };
  }
  if (state.innings === 1) {
    return {
      cycle: state.cycle,
      innings: 2,
      over: 1,
    };
  }
  return {
    cycle: state.cycle + 1,
    innings: 1,
    over: 1,
  };
}

export function createFreshCycleState(
  prev: Pick<MatchSnapshot, '_id' | 'title' | 'teamA' | 'teamB' | 'seq' | 'oldestRetainedSeq'>,
  cycle: number
): MatchSnapshot {
  return {
    _id: prev._id,
    title: prev.title,
    status: 'live',
    seq: prev.seq,
    cycle,
    innings: 1,
    over: 1,
    legalBallsInOver: 0,
    currentOverRuns: 0,
    teamA: prev.teamA,
    teamB: prev.teamB,
    battingTeam: prev.teamA,
    bowlingTeam: prev.teamB,
    innings1: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
    innings2: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
    striker: TEAM_A_BATTERS[0],
    nonStriker: TEAM_A_BATTERS[1],
    bowler: TEAM_B_BOWLERS[0],
    batterStats: [
      { name: TEAM_A_BATTERS[0], runs: 0, balls: 0, fours: 0, sixes: 0, out: false },
      { name: TEAM_A_BATTERS[1], runs: 0, balls: 0, fours: 0, sixes: 0, out: false },
    ],
    bowlerStats: [{ name: TEAM_B_BOWLERS[0], legalBalls: 0, runsConceded: 0, wickets: 0 }],
    target: null,
    oldestRetainedSeq: prev.oldestRetainedSeq,
  };
}

function cloneSnapshot(m: IMatch | MatchSnapshot): MatchSnapshot {
  return {
    _id: m._id,
    title: m.title,
    status: m.status,
    seq: m.seq,
    cycle: m.cycle,
    innings: m.innings,
    over: m.over,
    legalBallsInOver: m.legalBallsInOver,
    currentOverRuns: m.currentOverRuns,
    teamA: m.teamA,
    teamB: m.teamB,
    battingTeam: m.battingTeam,
    bowlingTeam: m.bowlingTeam,
    innings1: {
      runs: m.innings1.runs,
      wickets: m.innings1.wickets,
      legalBalls: m.innings1.legalBalls,
      oversDisplay: m.innings1.oversDisplay,
      runRate: m.innings1.runRate,
    },
    innings2: {
      runs: m.innings2.runs,
      wickets: m.innings2.wickets,
      legalBalls: m.innings2.legalBalls,
      oversDisplay: m.innings2.oversDisplay,
      runRate: m.innings2.runRate,
    },
    striker: m.striker,
    nonStriker: m.nonStriker,
    bowler: m.bowler,
    batterStats: m.batterStats.map((b) => ({
      name: b.name,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      out: b.out,
    })),
    bowlerStats: m.bowlerStats.map((b) => ({
      name: b.name,
      legalBalls: b.legalBalls,
      runsConceded: b.runsConceded,
      wickets: b.wickets,
    })),
    target: m.target,
    oldestRetainedSeq: m.oldestRetainedSeq,
  };
}

export function applyDelivery(
  current: IMatch | MatchSnapshot,
  delivery: DeliveryInput,
  maxOvers: number
): ApplyBallResult {
  const state = cloneSnapshot(current);
  const legal = isLegalDelivery(delivery.extraType);
  const nextSeq = state.seq + 1;
  const ballCycle = state.cycle;
  const ballInnings = state.innings;
  const ballOver = state.over;
  const ballBatter = state.striker;
  const ballBowler = state.bowler;
  const ballInOver = state.legalBallsInOver + 1;

  const totalBallRuns = delivery.batterRuns + delivery.extraRuns;
  const inningsKey = ballInnings === 1 ? 'innings1' : 'innings2';
  const inn = state[inningsKey];

  inn.runs += totalBallRuns;
  if (legal) {
    inn.legalBalls += 1;
  }
  if (delivery.wicket) {
    inn.wickets += 1;
  }
  inn.oversDisplay = formatOvers(inn.legalBalls);
  inn.runRate = computeRunRate(inn.runs, inn.legalBalls);

  // Update batter stats
  let strikerStat = state.batterStats.find((b) => b.name === ballBatter);
  if (!strikerStat) {
    strikerStat = { name: ballBatter, runs: 0, balls: 0, fours: 0, sixes: 0, out: false };
    state.batterStats.push(strikerStat);
  }
  if (delivery.extraType !== 'wide') {
    strikerStat.balls += 1;
  }
  if (delivery.extraType === 'none' || delivery.extraType === 'noball') {
    strikerStat.runs += delivery.batterRuns;
    if (delivery.batterRuns === 4) strikerStat.fours += 1;
    if (delivery.batterRuns === 6) strikerStat.sixes += 1;
  }
  if (delivery.wicket) {
    strikerStat.out = true;
  }

  // Update bowler stats
  let bowlerStat = state.bowlerStats.find((b) => b.name === ballBowler);
  if (!bowlerStat) {
    bowlerStat = { name: ballBowler, legalBalls: 0, runsConceded: 0, wickets: 0 };
    state.bowlerStats.push(bowlerStat);
  }
  if (legal) {
    bowlerStat.legalBalls += 1;
  }
  if (delivery.extraType !== 'bye' && delivery.extraType !== 'legbye') {
    bowlerStat.runsConceded += totalBallRuns;
  }
  if (delivery.wicket) {
    bowlerStat.wickets += 1;
  }

  const newOverRuns = state.currentOverRuns + totalBallRuns;
  const newLegalBallsInOver = state.legalBallsInOver + (legal ? 1 : 0);
  const overCompleted = legal && newLegalBallsInOver >= 6;

  const lineup = ballInnings === 1 ? TEAM_A_BATTERS : TEAM_B_BATTERS;
  const bowlers = ballInnings === 1 ? TEAM_B_BOWLERS : TEAM_A_BOWLERS;

  const allOut = inn.wickets >= lineup.length - 1;
  const oversFinished = overCompleted && ballOver >= maxOvers;
  const targetChased = ballInnings === 2 && state.target !== null && inn.runs >= state.target;
  const inningsEnded = allOut || oversFinished || targetChased;

  const overEndedForPredictions =
    overCompleted || inningsEnded
      ? {
          cycle: ballCycle,
          innings: ballInnings,
          over: ballOver,
          totalRuns: newOverRuns,
        }
      : null;

  const inningsEndedForVoid = inningsEnded
    ? {
        cycle: ballCycle,
        innings: ballInnings,
        endedOver: ballOver,
      }
    : null;

  // Handle batter replacement on wicket (if innings continues)
  if (delivery.wicket && !inningsEnded) {
    const usedNames = new Set(state.batterStats.map((b) => b.name));
    const nextBatter = lineup.find((name) => !usedNames.has(name));
    if (nextBatter) {
      state.striker = nextBatter;
      state.batterStats.push({
        name: nextBatter,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
      });
    }
  } else {
    // Rotate strike on odd runs off bat (or odd byes/legbyes)
    const runningRuns =
      delivery.extraType === 'bye' || delivery.extraType === 'legbye'
        ? delivery.extraRuns
        : delivery.batterRuns;
    if (runningRuns % 2 === 1) {
      const tmp = state.striker;
      state.striker = state.nonStriker;
      state.nonStriker = tmp;
    }
  }

  state.seq = nextSeq;

  if (!inningsEnded) {
    if (overCompleted) {
      state.over = ballOver + 1;
      state.legalBallsInOver = 0;
      state.currentOverRuns = 0;
      // End-of-over strike swap & bowler rotation
      const tmp = state.striker;
      state.striker = state.nonStriker;
      state.nonStriker = tmp;
      const nextBowlerIdx = ballOver % bowlers.length;
      const nextBowler = bowlers[nextBowlerIdx];
      state.bowler = nextBowler;
      if (!state.bowlerStats.some((b) => b.name === nextBowler)) {
        state.bowlerStats.push({ name: nextBowler, legalBalls: 0, runsConceded: 0, wickets: 0 });
      }
    } else {
      state.legalBallsInOver = newLegalBallsInOver;
      state.currentOverRuns = newOverRuns;
    }
    state.status = 'live';
  } else if (ballInnings === 1) {
    // Instant transition to innings 2
    state.status = 'live';
    state.innings = 2;
    state.over = 1;
    state.legalBallsInOver = 0;
    state.currentOverRuns = 0;
    state.target = state.innings1.runs + 1;
    state.battingTeam = state.teamB;
    state.bowlingTeam = state.teamA;
    state.striker = TEAM_B_BATTERS[0];
    state.nonStriker = TEAM_B_BATTERS[1];
    state.bowler = TEAM_A_BOWLERS[0];
    state.batterStats = [
      { name: TEAM_B_BATTERS[0], runs: 0, balls: 0, fours: 0, sixes: 0, out: false },
      { name: TEAM_B_BATTERS[1], runs: 0, balls: 0, fours: 0, sixes: 0, out: false },
    ];
    state.bowlerStats = [{ name: TEAM_A_BOWLERS[0], legalBalls: 0, runsConceded: 0, wickets: 0 }];
  } else {
    // Innings 2 ended -> instant transition to next cycle
    const fresh = createFreshCycleState(state, ballCycle + 1);
    return {
      nextState: fresh,
      ballRecord: {
        matchId: state._id,
        seq: nextSeq,
        cycle: ballCycle,
        innings: ballInnings,
        over: ballOver,
        ballInOver,
        batter: ballBatter,
        bowler: ballBowler,
        batterRuns: delivery.batterRuns,
        extraRuns: delivery.extraRuns,
        extraType: delivery.extraType,
        wicket: delivery.wicket,
        wicketKind: delivery.wicketKind,
        legal,
      },
      overEndedForPredictions,
      inningsEndedForVoid,
    };
  }

  return {
    nextState: state,
    ballRecord: {
      matchId: state._id,
      seq: nextSeq,
      cycle: ballCycle,
      innings: ballInnings,
      over: ballOver,
      ballInOver,
      batter: ballBatter,
      bowler: ballBowler,
      batterRuns: delivery.batterRuns,
      extraRuns: delivery.extraRuns,
      extraType: delivery.extraType,
      wicket: delivery.wicket,
      wicketKind: delivery.wicketKind,
      legal,
    },
    overEndedForPredictions,
    inningsEndedForVoid,
  };
}

export function generateRandomDelivery(rng: () => number = Math.random): DeliveryInput {
  const r = rng();
  if (r < 0.06) {
    const kinds = ['bowled', 'caught', 'lbw'];
    return {
      batterRuns: 0,
      extraRuns: 0,
      extraType: 'none',
      wicket: true,
      wicketKind: kinds[Math.floor(rng() * kinds.length)],
    };
  }
  if (r < 0.1) {
    return { batterRuns: 0, extraRuns: 1, extraType: 'wide', wicket: false, wicketKind: null };
  }
  if (r < 0.12) {
    return { batterRuns: 1, extraRuns: 1, extraType: 'noball', wicket: false, wicketKind: null };
  }
  if (r < 0.15) {
    return { batterRuns: 0, extraRuns: 1, extraType: 'legbye', wicket: false, wicketKind: null };
  }
  if (r < 0.4) {
    return { batterRuns: 0, extraRuns: 0, extraType: 'none', wicket: false, wicketKind: null };
  }
  if (r < 0.7) {
    return { batterRuns: 1, extraRuns: 0, extraType: 'none', wicket: false, wicketKind: null };
  }
  if (r < 0.82) {
    return { batterRuns: 2, extraRuns: 0, extraType: 'none', wicket: false, wicketKind: null };
  }
  if (r < 0.94) {
    return { batterRuns: 4, extraRuns: 0, extraType: 'none', wicket: false, wicketKind: null };
  }
  return { batterRuns: 6, extraRuns: 0, extraType: 'none', wicket: false, wicketKind: null };
}
