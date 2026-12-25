import mongoose, { Schema, type Document } from 'mongoose';
import type { ExtraType } from './Ball.js';

export interface StoredSerializedBall {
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

export interface ISimulationRequest extends Document {
  matchId: string;
  requestId: string;
  ballSeq: number;
  ball: StoredSerializedBall;
  createdAt: Date;
}

const storedBallSchema = new Schema<StoredSerializedBall>(
  {
    type: { type: String, enum: ['ball'], required: true, default: 'ball' },
    matchId: { type: String, required: true },
    seq: { type: Number, required: true },
    cycle: { type: Number, required: true },
    innings: { type: Number, enum: [1, 2], required: true },
    over: { type: Number, required: true },
    ballInOver: { type: Number, required: true },
    batter: { type: String, required: true },
    bowler: { type: String, required: true },
    batterRuns: { type: Number, required: true },
    extraRuns: { type: Number, required: true },
    extraType: {
      type: String,
      enum: ['none', 'wide', 'noball', 'bye', 'legbye'],
      required: true,
    },
    wicket: { type: Boolean, required: true },
    wicketKind: { type: String, default: null },
    legal: { type: Boolean, required: true },
    commentary: { type: String, default: null },
    timestamp: { type: String, required: true },
  },
  { _id: false }
);

const simulationRequestSchema = new Schema<ISimulationRequest>({
  matchId: { type: String, required: true },
  requestId: { type: String, required: true },
  ballSeq: { type: Number, required: true },
  ball: { type: storedBallSchema, required: true },
  createdAt: { type: Date, required: true, default: Date.now },
});

simulationRequestSchema.index({ matchId: 1, requestId: 1 }, { unique: true });

export const SimulationRequest = mongoose.model<ISimulationRequest>(
  'SimulationRequest',
  simulationRequestSchema
);

/**
 * Drops any legacy TTL index on `createdAt` so committed simulation request receipts
 * remain durable for as long as clients may retry them.
 */
export async function ensureDurableSimulationRequestIndexes(): Promise<void> {
  try {
    const indexes = await SimulationRequest.collection.indexes();
    for (const idx of indexes) {
      if (idx.name && idx.expireAfterSeconds !== undefined) {
        try {
          await SimulationRequest.collection.dropIndex(idx.name);
        } catch (err) {
          const mongoErr = err as { code?: number; codeName?: string };
          // Another instance may have already dropped this legacy TTL index concurrently.
          if (mongoErr?.code === 27 || mongoErr?.codeName === 'IndexNotFound') {
            continue;
          }
          throw err;
        }
      }
    }
  } catch (err) {
    const mongoErr = err as { code?: number; codeName?: string };
    // Collection does not exist yet on a fresh database — ignore NamespaceNotFound.
    if (mongoErr?.code === 26 || mongoErr?.codeName === 'NamespaceNotFound') {
      return;
    }
    throw err;
  }
}
