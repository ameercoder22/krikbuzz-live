import mongoose, { Schema } from 'mongoose';

export type MatchStatus = 'live' | 'innings_break' | 'completed';

export interface InningsScore {
  runs: number;
  wickets: number;
  legalBalls: number;
  oversDisplay: string;
  runRate: number;
}

export interface BatterStat {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
}

export interface BowlerStat {
  name: string;
  legalBalls: number;
  runsConceded: number;
  wickets: number;
}

export interface IMatch {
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
  createdAt: Date;
  updatedAt: Date;
}

const inningsScoreSchema = new Schema<InningsScore>(
  {
    runs: { type: Number, required: true, default: 0 },
    wickets: { type: Number, required: true, default: 0 },
    legalBalls: { type: Number, required: true, default: 0 },
    oversDisplay: { type: String, required: true, default: '0.0' },
    runRate: { type: Number, required: true, default: 0 },
  },
  { _id: false }
);

const batterStatSchema = new Schema<BatterStat>(
  {
    name: { type: String, required: true },
    runs: { type: Number, required: true, default: 0 },
    balls: { type: Number, required: true, default: 0 },
    fours: { type: Number, required: true, default: 0 },
    sixes: { type: Number, required: true, default: 0 },
    out: { type: Boolean, required: true, default: false },
  },
  { _id: false }
);

const bowlerStatSchema = new Schema<BowlerStat>(
  {
    name: { type: String, required: true },
    legalBalls: { type: Number, required: true, default: 0 },
    runsConceded: { type: Number, required: true, default: 0 },
    wickets: { type: Number, required: true, default: 0 },
  },
  { _id: false }
);

const matchSchema = new Schema<IMatch>(
  {
    _id: { type: String, required: true },
    title: { type: String, required: true },
    status: {
      type: String,
      enum: ['live', 'innings_break', 'completed'],
      default: 'live',
      required: true,
    },
    seq: { type: Number, required: true, default: 0 },
    cycle: { type: Number, required: true, default: 1 },
    innings: { type: Number, enum: [1, 2], required: true, default: 1 },
    over: { type: Number, required: true, default: 1 },
    legalBallsInOver: { type: Number, required: true, default: 0 },
    currentOverRuns: { type: Number, required: true, default: 0 },
    teamA: { type: String, required: true },
    teamB: { type: String, required: true },
    battingTeam: { type: String, required: true },
    bowlingTeam: { type: String, required: true },
    innings1: { type: inningsScoreSchema, required: true, default: () => ({}) },
    innings2: { type: inningsScoreSchema, required: true, default: () => ({}) },
    striker: { type: String, required: true },
    nonStriker: { type: String, required: true },
    bowler: { type: String, required: true },
    batterStats: { type: [batterStatSchema], default: [] },
    bowlerStats: { type: [bowlerStatSchema], default: [] },
    target: { type: Number, default: null },
    oldestRetainedSeq: { type: Number, required: true, default: 1 },
  },
  { timestamps: true }
);

export const Match = mongoose.model<IMatch>('Match', matchSchema);
