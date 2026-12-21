import mongoose, { Schema, type Document } from 'mongoose';

export type ExtraType = 'none' | 'wide' | 'noball' | 'bye' | 'legbye';

export interface IBall extends Document {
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
  timestamp: Date;
}

const ballSchema = new Schema<IBall>({
  matchId: { type: String, required: true },
  seq: { type: Number, required: true },
  cycle: { type: Number, required: true },
  innings: { type: Number, enum: [1, 2], required: true },
  over: { type: Number, required: true },
  ballInOver: { type: Number, required: true },
  batter: { type: String, required: true },
  bowler: { type: String, required: true },
  batterRuns: { type: Number, required: true, default: 0 },
  extraRuns: { type: Number, required: true, default: 0 },
  extraType: {
    type: String,
    enum: ['none', 'wide', 'noball', 'bye', 'legbye'],
    default: 'none',
    required: true,
  },
  wicket: { type: Boolean, required: true, default: false },
  wicketKind: { type: String, default: null },
  legal: { type: Boolean, required: true, default: true },
  commentary: { type: String, default: null },
  timestamp: { type: Date, required: true, default: Date.now },
});

ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, cycle: 1, timestamp: 1 });

export const Ball = mongoose.model<IBall>('Ball', ballSchema);
