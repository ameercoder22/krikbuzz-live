import { SimulatorLease } from '../models/SimulatorLease.js';

export const DEFAULT_LEASE_TTL_MS = 15_000;
export const DEFAULT_LEASE_RENEW_MS = 5_000;

export interface LeaseInfo {
  matchId: string;
  ownerId: string;
  fencingToken: number;
  expiresAt: Date;
}

export class LeaseNotHeldError extends Error {
  constructor(matchId: string, reason = 'Instance does not hold the active simulator lease') {
    super(`Simulator lease not held for match "${matchId}": ${reason}`);
    this.name = 'LeaseNotHeldError';
  }
}

/**
 * Atomically acquires the simulator lease for matchId if it is expired or does not yet exist,
 * or returns the existing unexpired lease if already owned by ownerId.
 * Increments fencingToken on every new acquisition / takeover.
 */
export async function acquireLease(
  matchId: string,
  ownerId: string,
  ttlMs = DEFAULT_LEASE_TTL_MS
): Promise<LeaseInfo | null> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);

  // 1. Atomic takeover of an expired lease (increments fencingToken)
  const taken = await SimulatorLease.findOneAndUpdate(
    { _id: matchId, expiresAt: { $lte: now } },
    { $set: { ownerId, expiresAt }, $inc: { fencingToken: 1 } },
    { new: true }
  ).lean();

  if (taken) {
    return {
      matchId,
      ownerId: taken.ownerId,
      fencingToken: taken.fencingToken,
      expiresAt: taken.expiresAt,
    };
  }

  // 2. Already owned by this ownerId and unexpired -> extend TTL without changing token
  const mine = await SimulatorLease.findOneAndUpdate(
    { _id: matchId, ownerId, expiresAt: { $gt: now } },
    { $set: { expiresAt } },
    { new: true }
  ).lean();

  if (mine) {
    return {
      matchId,
      ownerId: mine.ownerId,
      fencingToken: mine.fencingToken,
      expiresAt: mine.expiresAt,
    };
  }

  // 3. First-time creation; handle duplicate-key race cleanly
  try {
    const created = await SimulatorLease.create({
      _id: matchId,
      ownerId,
      fencingToken: 1,
      expiresAt,
    });
    return {
      matchId,
      ownerId: created.ownerId,
      fencingToken: created.fencingToken,
      expiresAt: created.expiresAt,
    };
  } catch (err) {
    const mongoErr = err as { code?: number };
    if (mongoErr?.code === 11000) {
      // Another instance created the lease concurrently
      return null;
    }
    throw err;
  }
}

/**
 * Renews an active lease held by (ownerId, fencingToken).
 * Returns null if the lease expired or was taken over by another owner.
 */
export async function renewLease(
  matchId: string,
  ownerId: string,
  fencingToken: number,
  ttlMs = DEFAULT_LEASE_TTL_MS
): Promise<LeaseInfo | null> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);

  const renewed = await SimulatorLease.findOneAndUpdate(
    {
      _id: matchId,
      ownerId,
      fencingToken,
      expiresAt: { $gt: now },
    },
    { $set: { expiresAt } },
    { new: true }
  ).lean();

  if (!renewed) {
    return null;
  }

  return {
    matchId,
    ownerId: renewed.ownerId,
    fencingToken: renewed.fencingToken,
    expiresAt: renewed.expiresAt,
  };
}

/**
 * Releases the lease immediately by setting expiresAt to the past,
 * only if still owned by ownerId (and matching fencingToken if provided).
 */
export async function releaseLease(
  matchId: string,
  ownerId: string,
  fencingToken?: number
): Promise<boolean> {
  const filter: Record<string, unknown> = { _id: matchId, ownerId };
  if (fencingToken !== undefined) {
    filter.fencingToken = fencingToken;
  }

  const res = await SimulatorLease.updateOne(filter, {
    $set: { expiresAt: new Date(Date.now() - 1) },
  });
  return res.modifiedCount > 0;
}
