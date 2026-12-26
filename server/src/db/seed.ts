import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { User } from '../models/User.js';
import { Match } from '../models/Match.js';
import { Prediction } from '../models/Prediction.js';
import {
  SimulationRequest,
  ensureDurableSimulationRequestIndexes,
} from '../models/SimulationRequest.js';

const BCRYPT_ROUNDS = 10;

export class AdminProvisioningError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdminProvisioningError';
  }
}

export interface SeedAdminOptions {
  email?: string;
  password?: string;
  name?: string;
  resetExisting?: boolean;
}

/**
 * Safely provisions the configured administrator account and revokes any stale
 * admin accounts whose email no longer matches ADMIN_EMAIL.
 *
 * Security invariants:
 * 1. Changing/removing ADMIN_EMAIL demotes any previous admin account to 'fan'.
 * 2. An unused email is created directly with ADMIN_PASSWORD and role 'admin'.
 * 3. A pre-registered 'fan' account is NEVER promoted while keeping its publicly
 *    registered password; promotion requires explicit resetExisting=true
 *    (ADMIN_RESET_EXISTING=true), which overwrites passwordHash with ADMIN_PASSWORD.
 */
export async function seedAdmin(options: SeedAdminOptions = {}): Promise<void> {
  const email = (options.email ?? env.ADMIN_EMAIL).toLowerCase().trim();
  const password = options.password ?? env.ADMIN_PASSWORD;
  const name = (options.name ?? env.ADMIN_NAME).trim();
  const resetExisting = options.resetExisting ?? env.ADMIN_RESET_EXISTING;

  // 1. Revoke any previously seeded admin whose email no longer matches ADMIN_EMAIL
  await User.updateMany(
    { role: 'admin', email: { $ne: email } },
    { $set: { role: 'fan' }, $inc: { tokenVersion: 1 } }
  );

  // 2. Provision target admin email safely
  const existing = await User.findOne({ email });
  if (!existing) {
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    await User.create({
      email,
      passwordHash,
      name,
      role: 'admin',
    });
    return;
  }

  if (existing.role === 'admin') {
    if (resetExisting) {
      existing.passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      existing.name = name;
      await existing.save();
    }
    return;
  }

  // Existing account is a publicly registered 'fan': refuse silent promotion
  if (!resetExisting) {
    throw new AdminProvisioningError(
      'Refusing to promote an existing fan account to admin without explicit credential reset (set ADMIN_RESET_EXISTING=true)'
    );
  }

  // Explicit credential reset: invalidate the publicly registered password & prior tokens before promoting
  existing.passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  existing.name = name;
  existing.role = 'admin';
  existing.tokenVersion = (existing.tokenVersion ?? 0) + 1;
  await existing.save();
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

export async function seedInitialData(adminOptions?: SeedAdminOptions): Promise<void> {
  try {
    await seedAdmin(adminOptions);
  } catch (err) {
    if (err instanceof AdminProvisioningError) {
      console.error(`Admin provisioning skipped (fail-closed): ${err.message}`);
    } else {
      throw err;
    }
  }
  await ensureDurableSimulationRequestIndexes();
  await SimulationRequest.createIndexes();
  await Prediction.createIndexes();
  await seedDemoMatch();
}
