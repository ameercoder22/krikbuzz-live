import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { User } from '../models/User.js';
import { Match } from '../models/Match.js';

const BCRYPT_ROUNDS = 10;

export async function seedAdmin(): Promise<void> {
  const email = env.ADMIN_EMAIL.toLowerCase().trim();
  const existing = await User.findOne({ email });
  if (!existing) {
    const passwordHash = await bcrypt.hash(env.ADMIN_PASSWORD, BCRYPT_ROUNDS);
    await User.create({
      email,
      passwordHash,
      name: env.ADMIN_NAME,
      role: 'admin',
    });
    return;
  }

  if (existing.role !== 'admin') {
    existing.role = 'admin';
    await existing.save();
  }
}

export async function seedDemoMatch(): Promise<void> {
  const existing = await Match.findById('demo');
  if (existing) {
    return;
  }

  await Match.create({
    _id: 'demo',
    title: 'India vs Australia — Live Demo T20',
    status: 'live',
    seq: 0,
    cycle: 1,
    innings: 1,
    over: 1,
    legalBallsInOver: 0,
    currentOverRuns: 0,
    teamA: 'India',
    teamB: 'Australia',
    battingTeam: 'India',
    bowlingTeam: 'Australia',
    innings1: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
    innings2: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
    striker: 'R. Sharma',
    nonStriker: 'V. Kohli',
    bowler: 'M. Starc',
    batterStats: [
      { name: 'R. Sharma', runs: 0, balls: 0, fours: 0, sixes: 0, out: false },
      { name: 'V. Kohli', runs: 0, balls: 0, fours: 0, sixes: 0, out: false },
    ],
    bowlerStats: [{ name: 'M. Starc', legalBalls: 0, runsConceded: 0, wickets: 0 }],
    target: null,
    oldestRetainedSeq: 1,
  });
}

export async function seedInitialData(): Promise<void> {
  await Promise.all([seedAdmin(), seedDemoMatch()]);
}
