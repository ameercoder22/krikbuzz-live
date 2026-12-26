import mongoose, { Schema } from 'mongoose';

/** One counter per AI purpose per UTC day. `_id` looks like "2026-12-27:moderation". */
export interface IAiUsage {
  _id: string;
  count: number;
  expiresAt: Date;
}

const aiUsageSchema = new Schema<IAiUsage>({
  _id: { type: String, required: true },
  count: { type: Number, required: true, default: 0 },
  expiresAt: { type: Date, required: true },
});

aiUsageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const AiUsage = mongoose.model<IAiUsage>('AiUsage', aiUsageSchema);
