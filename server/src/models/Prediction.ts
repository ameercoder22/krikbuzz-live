import mongoose, { Schema, type Document, type Types } from 'mongoose';

export type PredictionBucket = '0-5' | '6-10' | '11+';

export interface IPrediction extends Document {
  userId: Types.ObjectId;
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  points: number | null;
  scored: boolean;
  void: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const predictionSchema = new Schema<IPrediction>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    matchId: { type: String, required: true },
    cycle: { type: Number, required: true },
    innings: { type: Number, enum: [1, 2], required: true },
    over: { type: Number, required: true },
    bucket: {
      type: String,
      enum: ['0-5', '6-10', '11+'],
      required: true,
    },
    points: { type: Number, default: null },
    scored: { type: Boolean, default: false, required: true },
    void: { type: Boolean, default: false, required: true },
  },
  { timestamps: true }
);

predictionSchema.index(
  { userId: 1, matchId: 1, cycle: 1, innings: 1, over: 1 },
  { unique: true }
);
predictionSchema.index({ matchId: 1, cycle: 1, scored: 1 });
predictionSchema.index({ matchId: 1, scored: 1, void: 1 });

export const Prediction = mongoose.model<IPrediction>('Prediction', predictionSchema);
