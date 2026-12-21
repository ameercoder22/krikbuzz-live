import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { User } from '../models/User.js';
import { validateBody } from '../middleware/validate.js';
import { requireAuth, signAuthToken, type AuthRequest } from '../middleware/auth.js';

const BCRYPT_ROUNDS = 10;

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  name: z.string().trim().min(1, 'Name is required').max(80),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1, 'Password is required'),
});

export const authRouter = Router();

authRouter.post('/signup', validateBody(signupSchema), async (req, res, next) => {
  try {
    const { email, password, name } = req.body as z.infer<typeof signupSchema>;
    const normalizedEmail = email.toLowerCase().trim();

    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      res.status(409).json({ error: 'Email already registered' });
      return;
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const user = await User.create({
      email: normalizedEmail,
      passwordHash,
      name: name.trim(),
      role: 'fan', // Signup always creates a fan; admin is seeded from env
    });

    const publicUser = user.toPublic();
    const token = signAuthToken(publicUser);
    res.status(201).json({ token, user: publicUser });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', validateBody(loginSchema), async (req, res, next) => {
  try {
    const { email, password } = req.body as z.infer<typeof loginSchema>;
    const normalizedEmail = email.toLowerCase().trim();

    const user = await User.findOne({ email: normalizedEmail });
    if (!user) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const publicUser = user.toPublic();
    const token = signAuthToken(publicUser);
    res.json({ token, user: publicUser });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, (req: AuthRequest, res) => {
  res.json({ user: req.user });
});
