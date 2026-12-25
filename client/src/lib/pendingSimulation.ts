export const PENDING_SIMULATION_STORAGE_KEY = 'krikbuzz_pending_simulation_v1';
export const PENDING_SIMULATION_KEY_PREFIX = 'krikbuzz_pending_simulation_v2:';

export interface PendingSimulationRecord {
  matchId: string;
  requestId: string;
  preSubmitSeq: number;
  preSubmitCycle: number;
  createdAt: string;
}

type LegacyPendingMap = Record<string, Record<string, PendingSimulationRecord>>;

function getPendingSimulationMatchPrefix(matchId: string): string {
  return `${PENDING_SIMULATION_KEY_PREFIX}${encodeURIComponent(matchId)}:`;
}

export function getPendingSimulationKey(matchId: string, requestId: string): string {
  return `${getPendingSimulationMatchPrefix(matchId)}${encodeURIComponent(requestId)}`;
}

function isValidRecord(value: unknown, expectedMatchId: string): value is PendingSimulationRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Partial<PendingSimulationRecord>;
  return (
    r.matchId === expectedMatchId &&
    typeof r.requestId === 'string' &&
    r.requestId.trim().length > 0 &&
    typeof r.preSubmitSeq === 'number' &&
    Number.isFinite(r.preSubmitSeq) &&
    typeof r.preSubmitCycle === 'number' &&
    Number.isFinite(r.preSubmitCycle) &&
    typeof r.createdAt === 'string'
  );
}

function readLegacyMap(): LegacyPendingMap {
  try {
    const raw = window.localStorage.getItem(PENDING_SIMULATION_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }

    const normalized: LegacyPendingMap = {};
    for (const [matchId, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;

      // Legacy v1 single-record-per-match format: { [matchId]: PendingSimulationRecord }
      if (isValidRecord(entry, matchId)) {
        normalized[matchId] = { [entry.requestId]: entry };
        continue;
      }

      // Legacy v1 bucket format: { [matchId]: { [requestId]: PendingSimulationRecord } }
      const bucket: Record<string, PendingSimulationRecord> = {};
      for (const [reqKey, maybeRecord] of Object.entries(entry as Record<string, unknown>)) {
        if (isValidRecord(maybeRecord, matchId)) {
          bucket[maybeRecord.requestId || reqKey] = maybeRecord;
        }
      }
      if (Object.keys(bucket).length > 0) {
        normalized[matchId] = bucket;
      }
    }
    return normalized;
  } catch {
    return {};
  }
}

function writeLegacyMap(map: LegacyPendingMap): boolean {
  try {
    if (Object.keys(map).length === 0) {
      window.localStorage.removeItem(PENDING_SIMULATION_STORAGE_KEY);
    } else {
      window.localStorage.setItem(PENDING_SIMULATION_STORAGE_KEY, JSON.stringify(map));
    }
    return true;
  } catch {
    // Ignore storage errors (private browsing / quota)
    return false;
  }
}

type PendingSimulationListener = (records: PendingSimulationRecord[]) => void;

const sameDocumentListeners = new Map<string, Set<PendingSimulationListener>>();

function notifySameDocumentSubscribers(matchId: string): void {
  const listeners = sameDocumentListeners.get(matchId);
  if (!listeners || listeners.size === 0) {
    return;
  }
  const records = readPendingSimulations(matchId);
  for (const listener of [...listeners]) {
    listener([...records]);
  }
}

export function createSimulationRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `sim-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function readPendingSimulations(matchId: string): PendingSimulationRecord[] {
  const byRequestId = new Map<string, PendingSimulationRecord>();
  const prefix = getPendingSimulationMatchPrefix(matchId);

  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(prefix)) continue;
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isValidRecord(parsed, matchId)) {
          byRequestId.set(parsed.requestId, parsed);
        }
      } catch {
        // Ignore corrupted individual record
      }
    }
  } catch {
    // Ignore storage errors (private browsing / unavailable)
  }

  // Merge legacy v1 records without overwriting independent v2 entries
  const legacyBucket = readLegacyMap()[matchId];
  if (legacyBucket) {
    for (const record of Object.values(legacyBucket)) {
      if (!byRequestId.has(record.requestId)) {
        byRequestId.set(record.requestId, record);
      }
    }
  }

  return [...byRequestId.values()].sort((a, b) => {
    if (a.createdAt !== b.createdAt) {
      return a.createdAt < b.createdAt ? -1 : 1;
    }
    return a.requestId < b.requestId ? -1 : a.requestId > b.requestId ? 1 : 0;
  });
}

export function readPendingSimulation(matchId: string): PendingSimulationRecord | null {
  return readPendingSimulations(matchId)[0] ?? null;
}

/**
 * Persists a single pending simulation record under its own independent localStorage key.
 * Returns `true` if persisted safely, or `false` if storage is unavailable/full.
 */
export function writePendingSimulation(record: PendingSimulationRecord): boolean {
  try {
    window.localStorage.setItem(
      getPendingSimulationKey(record.matchId, record.requestId),
      JSON.stringify(record)
    );
  } catch {
    return false;
  }
  notifySameDocumentSubscribers(record.matchId);
  return true;
}

export function clearPendingSimulation(matchId: string, requestId: string): void {
  let v2Removed = false;
  let legacyRemoved = false;

  try {
    window.localStorage.removeItem(getPendingSimulationKey(matchId, requestId));
    v2Removed = true;
  } catch {
    // Ignore storage errors (private browsing / unavailable)
  }

  // Only touch legacy v1 storage if the legacy key actually exists and holds this request
  let hasLegacyKey = false;
  try {
    hasLegacyKey = window.localStorage.getItem(PENDING_SIMULATION_STORAGE_KEY) !== null;
  } catch {
    hasLegacyKey = false;
  }

  if (hasLegacyKey) {
    const legacy = readLegacyMap();
    const bucket = legacy[matchId];
    if (bucket && requestId in bucket) {
      delete bucket[requestId];
      if (Object.keys(bucket).length === 0) {
        delete legacy[matchId];
      }
      legacyRemoved = writeLegacyMap(legacy);
    }
  }

  if (v2Removed || legacyRemoved) {
    notifySameDocumentSubscribers(matchId);
  }
}

export function subscribePendingSimulations(
  matchId: string,
  onChange: (records: PendingSimulationRecord[]) => void
): () => void {
  const prefix = getPendingSimulationMatchPrefix(matchId);
  const listener: PendingSimulationListener = (records) => {
    onChange(records);
  };

  let listeners = sameDocumentListeners.get(matchId);
  if (!listeners) {
    listeners = new Set();
    sameDocumentListeners.set(matchId, listeners);
  }
  listeners.add(listener);

  const onStorage = (event: StorageEvent) => {
    if (
      event.key !== null &&
      event.key !== PENDING_SIMULATION_STORAGE_KEY &&
      !event.key.startsWith(prefix)
    ) {
      return;
    }
    onChange(readPendingSimulations(matchId));
  };
  window.addEventListener('storage', onStorage);

  let unsubscribed = false;
  return () => {
    if (unsubscribed) return;
    unsubscribed = true;
    window.removeEventListener('storage', onStorage);
    const currentListeners = sameDocumentListeners.get(matchId);
    if (currentListeners) {
      currentListeners.delete(listener);
      if (currentListeners.size === 0) {
        sameDocumentListeners.delete(matchId);
      }
    }
  };
}
