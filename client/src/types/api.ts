export type UserRole = 'fan' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  tokenVersion: number;
}

export interface AuthResponse {
  token: string;
  user: PublicUser;
}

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

export interface OpenPredictionWindow {
  cycle: number;
  innings: 1 | 2;
  over: number;
}

export interface SerializedMatch {
  id: string;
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
  openPrediction?: OpenPredictionWindow;
  updatedAt: string;
}

export type ExtraType = 'none' | 'wide' | 'noball' | 'bye' | 'legbye';

export interface SerializedBall {
  type: 'ball';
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
  commentary: string | null;
  timestamp: string;
}

export interface BallsResponse {
  balls: SerializedBall[];
  truncated?: boolean;
  oldestRetainedSeq?: number;
  recoveryFromSeq?: number;
}

export interface MatchesResponse {
  matches: SerializedMatch[];
}

export interface SimulateResponse {
  ball: SerializedBall;
  match: SerializedMatch;
  requestId?: string;
  replayed?: boolean;
}

export type SimulationStatusResponse =
  | {
      status: 'committed';
      requestId: string;
      ball: SerializedBall;
      match: SerializedMatch;
    }
  | {
      status: 'pending' | 'not_found';
      requestId: string;
      match: SerializedMatch;
    };

export type ResyncReason = 'pruned' | 'ahead' | 'gap' | 'overflow';

export type PredictionBucket = '0-5' | '6-10' | '11+';

export interface SerializedPrediction {
  id: string;
  matchId: string;
  userId: string;
  cycle: number;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  points: number | null;
  scored: boolean;
  void: boolean;
  createdAt: string;
}

export interface PredictionsResponse {
  predictions: SerializedPrediction[];
}

export interface CreatePredictionResponse {
  prediction: SerializedPrediction;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  correct: number;
  total: number;
}

export interface LeaderboardResponse {
  matchId: string;
  entries: LeaderboardEntry[];
}

export interface SerializedChatMessage {
  type: 'chat';
  matchId: string;
  id: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface ChatHistoryResponse {
  messages: SerializedChatMessage[];
}

export interface SendChatResponse {
  message: SerializedChatMessage;
}

export interface AskResponse {
  answer: string;
}

export type ServerWsMessage =
  | SerializedBall
  | {
      type: 'resync';
      matchId: string;
      seq: number;
      match: SerializedMatch;
      reason?: ResyncReason;
    }
  | {
      type: 'score';
      matchId: string;
      seq: number;
      match: SerializedMatch;
    }
  | {
      type: 'leaderboard';
      matchId: string;
      cycle: number;
      entries: LeaderboardEntry[];
    }
  | {
      type: 'commentary';
      matchId: string;
      seq: number;
      commentary: string;
    }
  | SerializedChatMessage
  | {
      type: 'live';
      matchId: string;
      seq: number;
      match: SerializedMatch;
    };
