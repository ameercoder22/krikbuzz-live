import mongoose, { Schema, type Document } from 'mongoose';

export type UserRole = 'fan' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  tokenVersion: number;
}

export interface IUser extends Document {
  email: string;
  passwordHash: string;
  name: string;
  role: UserRole;
  tokenVersion: number;
  createdAt: Date;
  updatedAt: Date;
  toPublic(): PublicUser;
}

const userSchema = new Schema<IUser>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    passwordHash: {
      type: String,
      required: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    role: {
      type: String,
      enum: ['fan', 'admin'],
      default: 'fan',
      required: true,
    },
    tokenVersion: {
      type: Number,
      default: 0,
      required: true,
    },
  },
  { timestamps: true }
);

userSchema.methods.toPublic = function toPublic(): PublicUser {
  return {
    id: String(this._id),
    email: this.email,
    name: this.name,
    role: this.role,
    tokenVersion: this.tokenVersion ?? 0,
  };
};

export const User = mongoose.model<IUser>('User', userSchema);
