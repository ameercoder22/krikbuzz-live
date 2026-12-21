import mongoose, { Schema } from 'mongoose';

export interface ISimulatorLease {
  _id: string; // matchId (e.g. 'demo')
  ownerId: string;
  fencingToken: number;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const simulatorLeaseSchema = new Schema<ISimulatorLease>(
  {
    _id: { type: String, required: true },
    ownerId: { type: String, required: true },
    fencingToken: { type: Number, required: true, default: 1 },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

export const SimulatorLease = mongoose.model<ISimulatorLease>(
  'SimulatorLease',
  simulatorLeaseSchema
);
