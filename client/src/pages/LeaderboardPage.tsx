import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, fetchLeaderboard } from '../lib/api';
import type { ConnectionStatus } from '../hooks/useMatchSocket';
import type { MatchStreamState } from '../lib/matchStream';
import type { LeaderboardEntry, PublicUser } from '../types/api';
import { StatusBadge, type StatusBadgeVariant } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { EmptyState, ErrorBanner, LoadingSkeleton } from '../components/ui/States';

interface LeaderboardPageProps {
  matchId: string;
  stream: MatchStreamState;
  connectionStatus: ConnectionStatus;
  matchesLoading: boolean;
  matchesError: string | null;
  onRetryMatches: () => void;
  user: PublicUser | null;
  onGoToPredictions: () => void;
  onGoToMatch: () => void;
}

function getConnectionBadgeVariant(status: ConnectionStatus): {
  variant: StatusBadgeVariant;
  label: string;
} {
  switch (status) {
    case 'live':
      return { variant: 'live', label: 'LIVE' };
    case 'replaying':
      return { variant: 'replaying', label: 'SYNCING' };
    case 'reconnecting':
      return { variant: 'reconnecting', label: 'RECONNECTING' };
    case 'offline':
      return { variant: 'offline', label: 'OFFLINE' };
    default:
      return { variant: 'replaying', label: 'CONNECTING' };
  }
}

function formatAccuracy(correct: number, total: number): string {
  if (total <= 0) return '—';
  return `${Math.round((correct / total) * 100)}%`;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'F';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function LeaderboardPage({
  matchId,
  stream,
  connectionStatus,
  matchesLoading,
  matchesError,
  onRetryMatches,
  user,
  onGoToPredictions,
  onGoToMatch,
}: LeaderboardPageProps) {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const leaderboardVersionRef = useRef<number>(stream.leaderboardVersion);
  leaderboardVersionRef.current = stream.leaderboardVersion;
  const appliedWsVersionRef = useRef<number>(0);
  const prevConnectionStatusRef = useRef<ConnectionStatus>(connectionStatus);
  const prevMatchIdRef = useRef<string>(matchId);

  const loadLeaderboard = useCallback(
    async (signal?: AbortSignal) => {
      if (!matchId) {
        setEntries([]);
        setLoading(false);
        return;
      }

      const startWsVersion = leaderboardVersionRef.current;
      setLoading((prev) => (prev ? true : entries.length === 0));
      setError(null);

      try {
        const res = await fetchLeaderboard(matchId, signal);
        if (signal?.aborted) return;
        // Ignore stale HTTP response if a newer WS leaderboard update arrived while in flight
        if (leaderboardVersionRef.current > startWsVersion) {
          return;
        }
        setEntries(res.entries);
      } catch (err) {
        if (signal?.aborted) return;
        if (leaderboardVersionRef.current > startWsVersion) {
          return;
        }
        setError(err instanceof ApiError ? err.message : 'Unable to load leaderboard standings.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [matchId, entries.length]
  );

  // Reset tracking when switching matches
  useEffect(() => {
    if (prevMatchIdRef.current !== matchId) {
      prevMatchIdRef.current = matchId;
      appliedWsVersionRef.current = 0;
      prevConnectionStatusRef.current = connectionStatus;
      setEntries([]);
      setLoading(true);
      setError(null);
    }
  }, [matchId, connectionStatus]);

  // Initial HTTP fetch (and manual retry)
  useEffect(() => {
    const controller = new AbortController();
    void loadLeaderboard(controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId, reloadNonce]);

  // Adopt live WebSocket leaderboard updates immediately
  useEffect(() => {
    if (
      stream.leaderboard !== null &&
      stream.leaderboardVersion > appliedWsVersionRef.current
    ) {
      appliedWsVersionRef.current = stream.leaderboardVersion;
      setEntries(stream.leaderboard);
      setLoading(false);
      setError(null);
    }
  }, [stream.leaderboard, stream.leaderboardVersion]);

  // Reload leaderboard from REST when WebSocket returns to "live" after reconnect
  useEffect(() => {
    const prevStatus = prevConnectionStatusRef.current;
    prevConnectionStatusRef.current = connectionStatus;
    if (prevStatus !== 'live' && connectionStatus === 'live') {
      const controller = new AbortController();
      void loadLeaderboard(controller.signal);
      return () => controller.abort();
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionStatus, matchId]);

  const currentUserEntry = useMemo(() => {
    if (!user) return null;
    return entries.find((entry) => entry.userId === user.id) ?? null;
  }, [entries, user]);

  const podium = useMemo(() => entries.slice(0, 3), [entries]);
  const badge = getConnectionBadgeVariant(connectionStatus);

  return (
    <div className="flex flex-col gap-5 md:gap-6">
      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-outline-variant/40">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-headline text-headline-lg-mobile md:text-headline-lg text-on-surface">
              Leaderboard
            </h1>
            <StatusBadge variant={badge.variant} label={badge.label} compact />
          </div>
          <p className="font-body text-body-md text-on-surface-variant">
            Cumulative prediction standings across all cycles · Sorted by points, exact hits, then name.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button variant="secondary" onClick={onGoToMatch} className="px-4 py-2 text-label-sm">
            Match Centre
          </Button>
          <Button
            variant="with-icon"
            icon="bolt"
            onClick={onGoToPredictions}
            className="px-4 py-2 text-label-sm"
          >
            Predict Next Over
          </Button>
        </div>
      </header>

      {/* Match Load Error */}
      {matchesError ? (
        <ErrorBanner title="Could not load match data" message={matchesError} onRetry={onRetryMatches} />
      ) : null}

      {/* Leaderboard Fetch Error */}
      {error ? (
        <ErrorBanner
          title="Could not load leaderboard"
          message={error}
          onRetry={() => {
            setLoading(true);
            setReloadNonce((n) => n + 1);
          }}
        />
      ) : null}

      {/* Loading Skeleton */}
      {(loading || (matchesLoading && !stream.match)) && entries.length === 0 ? (
        <div className="flex flex-col gap-4" aria-busy="true">
          <div className="hidden md:grid md:grid-cols-3 gap-4">
            <LoadingSkeleton className="h-28 w-full" label="Loading leader card" />
            <LoadingSkeleton className="h-28 w-full" label="Loading leader card" />
            <LoadingSkeleton className="h-28 w-full" label="Loading leader card" />
          </div>
          <LoadingSkeleton className="h-64 w-full" label="Loading leaderboard standings" />
        </div>
      ) : null}

      {/* Empty State */}
      {!loading && !error && entries.length === 0 ? (
        <EmptyState
          icon="leaderboard"
          title="No scored predictions yet"
          description="Standings update live as soon as the first over with predictions is completed and scored."
          actionLabel="Make a Prediction"
          onAction={onGoToPredictions}
        />
      ) : null}

      {/* Current User Highlight Summary (when ranked) */}
      {!loading && currentUserEntry ? (
        <section
          aria-label="Your standing"
          className="bg-primary/15 rounded-lg border border-primary/50 p-4 flex flex-wrap items-center justify-between gap-4"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <span className="font-display text-display-md-mobile text-primary tabular-nums">
              #{currentUserEntry.rank}
            </span>
            <div className="flex flex-col min-w-0">
              <span className="font-title text-title-md text-on-surface truncate">
                {currentUserEntry.name} (You)
              </span>
              <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                {currentUserEntry.correct}/{currentUserEntry.total} exact ·{' '}
                {formatAccuracy(currentUserEntry.correct, currentUserEntry.total)} acc
              </span>
            </div>
          </div>
          <span className="font-mono text-mono-lg text-primary tabular-nums">
            {currentUserEntry.points} pts
          </span>
        </section>
      ) : null}

      {/* Desktop Top-3 Podium Cards */}
      {!loading && podium.length > 0 ? (
        <section aria-label="Top leaders" className="hidden md:grid md:grid-cols-3 gap-4 items-stretch">
          {podium.map((entry) => {
            const isFirst = entry.rank === 1;
            const isCurrent = Boolean(user && entry.userId === user.id);
            return (
              <Card
                key={entry.userId}
                active={isCurrent}
                className={`h-full flex flex-col justify-between gap-4 ${
                  isFirst ? 'border-tertiary/50' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`px-2.5 py-1 rounded font-mono text-mono-sm tabular-nums ${
                      isFirst
                        ? 'bg-tertiary-container text-on-tertiary-container'
                        : 'bg-surface-container-highest text-on-surface'
                    }`}
                  >
                    #{entry.rank}
                  </span>
                  <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                    {formatAccuracy(entry.correct, entry.total)} ACC
                  </span>
                </div>

                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    className={`w-11 h-11 rounded-full flex items-center justify-center font-headline text-title-md shrink-0 ${
                      isFirst
                        ? 'bg-tertiary/20 text-tertiary border border-tertiary/40'
                        : entry.rank === 2
                          ? 'bg-secondary/20 text-secondary border border-secondary/40'
                          : 'bg-primary/20 text-primary border border-primary/40'
                    }`}
                  >
                    {getInitials(entry.name)}
                  </div>
                  <div className="flex flex-col min-w-0">
                    <span className="font-title text-title-lg text-on-surface truncate">
                      {entry.name}
                      {isCurrent ? ' (You)' : ''}
                    </span>
                    <span
                      className={`font-mono text-mono-md tabular-nums ${
                        isFirst ? 'text-tertiary' : 'text-on-surface-variant'
                      }`}
                    >
                      {entry.points} pts
                    </span>
                  </div>
                </div>
              </Card>
            );
          })}
        </section>
      ) : null}

      {/* Full Standings Table */}
      {!loading && entries.length > 0 ? (
        <section aria-label="Full standings" className="bg-surface-container rounded-lg border border-outline-variant/40 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse" aria-label="Prediction leaderboard">
              <thead className="bg-surface-container-low border-b border-outline-variant/40">
                <tr>
                  <th
                    scope="col"
                    className="px-4 py-3 font-label text-label-sm uppercase text-on-surface-variant w-20"
                  >
                    Rank
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 font-label text-label-sm uppercase text-on-surface-variant"
                  >
                    Name
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 font-label text-label-sm uppercase text-on-surface-variant text-right"
                  >
                    Points
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 font-label text-label-sm uppercase text-on-surface-variant text-right"
                  >
                    Correct
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 font-label text-label-sm uppercase text-on-surface-variant text-right"
                  >
                    Total
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/30">
                {entries.map((entry) => {
                  const isCurrent = Boolean(user && entry.userId === user.id);
                  const isFirst = entry.rank === 1;
                  return (
                    <tr
                      key={entry.userId}
                      data-current-user={isCurrent ? 'true' : undefined}
                      className={
                        isCurrent
                          ? 'bg-primary/15 text-primary'
                          : 'hover:bg-surface-container-high/60 text-on-surface'
                      }
                    >
                      <td
                        className={`px-4 py-3.5 font-mono text-mono-md tabular-nums ${
                          isCurrent
                            ? 'text-primary'
                            : isFirst
                              ? 'text-tertiary'
                              : 'text-on-surface-variant'
                        }`}
                      >
                        #{entry.rank}
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`font-title text-title-md ${
                            isCurrent ? 'text-primary' : 'text-on-surface'
                          }`}
                        >
                          {entry.name}
                        </span>
                        {isCurrent ? (
                          <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded bg-primary/20 text-primary font-label text-label-sm">
                            You
                          </span>
                        ) : null}
                      </td>
                      <td
                        className={`px-4 py-3.5 text-right font-mono text-mono-md tabular-nums ${
                          isCurrent
                            ? 'text-primary'
                            : isFirst
                              ? 'text-tertiary'
                              : 'text-on-surface'
                        }`}
                      >
                        {entry.points}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-mono-md tabular-nums text-on-surface-variant">
                        {entry.correct}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-mono-md tabular-nums text-on-surface-variant">
                        {entry.total}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
