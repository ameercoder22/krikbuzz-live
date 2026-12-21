import mongoose, { Schema, type Document } from 'mongoose';

export type UserRole = 'fan' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface IUser extends Document {
  email: string;
  passwordHash: string;
  name: string;
  role: UserRole;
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
  },
  { timestamps: true }
);

userSchema.methods.toPublic = function toPublic(): PublicUser {
  return {
    id: String(this._id),
    email: this.email,
    name: this.name,
    role: this.role,
  };
};

export const User = mongoose.model<IUser>('User', userSchema);
