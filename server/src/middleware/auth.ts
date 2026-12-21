import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { User, type PublicUser, type UserRole } from '../models/User.js';

export interface AuthRequest extends Request {
  user?: PublicUser;
}

interface JwtPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
  tokenVersion?: number;
}

export function signAuthToken(user: PublicUser): string {
  const payload: JwtPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    tokenVersion: user.tokenVersion ?? 0,
  };
  return jwt.sign(payload, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
  });
}

export function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    const decoded = jwt.verify(token, env.JWT_SECRET) as JwtPayload;
    req.user = {
      id: decoded.sub,
      email: decoded.email,
      name: decoded.name,
      role: decoded.role,
      tokenVersion: typeof decoded.tokenVersion === 'number' ? decoded.tokenVersion : -1,
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function requireRole(...roles: UserRole[]) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      if (!roles.includes(req.user.role)) {
        res.status(403).json({ error: 'Insufficient permissions' });
        return;
      }

      // Admin-protected routes require BOTH the token role and stored DB role to be 'admin',
      // and tokenVersion must match the current stored version
      if (roles.includes('admin') && req.user.role === 'admin') {
        const stored = await User.findById(req.user.id)
          .select('role tokenVersion')
          .lean<{ role: UserRole; tokenVersion?: number }>();
        const storedVersion = stored?.tokenVersion ?? 0;
        if (!stored || stored.role !== 'admin' || storedVersion !== req.user.tokenVersion) {
          res.status(403).json({ error: 'Insufficient permissions' });
          return;
        }
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
