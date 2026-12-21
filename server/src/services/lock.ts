const matchLocks = new Map<string, Promise<void>>();

/**
 * Serializes async operations per matchId in-process.
 * Note: relies on a single deployed Node.js instance.
 * Not re-entrant: never call withMatchLock for the same matchId inside fn.
 */
export async function withMatchLock<T>(matchId: string, fn: () => Promise<T>): Promise<T> {
  const prev = matchLocks.get(matchId) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  matchLocks.set(matchId, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (matchLocks.get(matchId) === chained) {
      matchLocks.delete(matchId);
    }
  }
}
