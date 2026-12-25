import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ApiError, fetchUserPredictions, submitPrediction } from '../lib/api';
import { getActiveInningsScore, getTeamCode } from '../lib/cricket';
import type { ConnectionStatus } from '../hooks/useMatchSocket';
import type { MatchStreamState } from '../lib/matchStream';
import type {
  OpenPredictionWindow,
  PredictionBucket,
  PublicUser,
  SerializedPrediction,
} from '../types/api';
import { StatusBadge, type StatusBadgeVariant } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { EmptyState, ErrorBanner, LoadingSkeleton } from '../components/ui/States';

interface PredictionsPageProps {
  matchId: string;
  stream: MatchStreamState;
  connectionStatus: ConnectionStatus;
  matchesLoading: boolean;
  matchesError: string | null;
  onRetryMatches: () => void;
  user: PublicUser | null;
  token: string | null;
  onSignInClick: () => void;
  onGoToMatch: () => void;
  onGoToLeaderboard: () => void;
}

const BUCKET_OPTIONS: ReadonlyArray<{
  value: PredictionBucket;
  label: string;
  description: string;
}> = [
  { value: '0-5', label: '0–5', description: 'Tight over' },
  { value: '6-10', label: '6–10', description: 'Steady over' },
  { value: '11+', label: '11+', description: 'Big over' },
];

function getWindowKey(w: OpenPredictionWindow): string {
  return `${w.cycle}:${w.innings}:${w.over}`;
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

function formatPredictionOutcome(p: SerializedPrediction): {
  label: string;
  className: string;
} {
  if (p.void) {
    return {
      label: 'VOID',
      className: 'bg-surface-container-highest text-on-surface-variant border border-outline-variant/50',
    };
  }
  if (!p.scored) {
    return {
      label: 'PENDING',
      className: 'bg-surface-container-highest text-tertiary border border-tertiary/40',
    };
  }
  if (p.points === 10) {
    return {
      label: '+10 pts · Exact',
      className: 'bg-primary-container text-on-primary-container',
    };
  }
  if (p.points === 3) {
    return {
      label: '+3 pts · Adjacent',
      className: 'bg-secondary-container text-on-secondary-container',
    };
  }
  return {
    label: '0 pts · Miss',
    className: 'bg-error-container text-on-error-container',
  };
}

function formatBucketLabel(bucket: PredictionBucket): string {
  if (bucket === '0-5') return '0–5 runs';
  if (bucket === '6-10') return '6–10 runs';
  return '11+ runs';
}

export function PredictionsPage({
  matchId,
  stream,
  connectionStatus,
  matchesLoading,
  matchesError,
  onRetryMatches,
  user,
  token,
  onSignInClick,
  onGoToMatch,
  onGoToLeaderboard,
}: PredictionsPageProps) {
  const match = stream.match;
  const openPrediction = match?.openPrediction ?? null;
  const openWindowKey = openPrediction ? getWindowKey(openPrediction) : null;

  const [predictions, setPredictions] = useState<SerializedPrediction[]>([]);
  const [predictionsLoading, setPredictionsLoading] = useState(false);
  const [predictionsError, setPredictionsError] = useState<string | null>(null);
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const radioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const prevOpenWindowRef = useRef<{ key: string; label: string } | null>(null);
  const selectedBucketRef = useRef<PredictionBucket | null>(null);
  selectedBucketRef.current = selectedBucket;
  const prevRefreshSignalRef = useRef<{
    matchId: string;
    lbVersion: number;
    connectionStatus: ConnectionStatus;
  }>({
    matchId,
    lbVersion: stream.leaderboardVersion,
    connectionStatus,
  });

  const loadPredictions = useCallback(
    async (signal?: AbortSignal) => {
      if (!user || !token || !matchId) {
        setPredictions([]);
        setPredictionsLoading(false);
        setPredictionsError(null);
        return;
      }

      setPredictionsLoading(true);
      setPredictionsError(null);
      try {
        const res = await fetchUserPredictions(matchId, token, signal);
        if (signal?.aborted) return;
        setPredictions(res.predictions);
      } catch (err) {
        if (signal?.aborted) return;
        setPredictionsError(
          err instanceof ApiError ? err.message : 'Unable to load your predictions.'
        );
      } finally {
        if (!signal?.aborted) {
          setPredictionsLoading(false);
        }
      }
    },
    [matchId, token, user]
  );

  // Load user's predictions when matchId, user, token, or retry changes
  useEffect(() => {
    const controller = new AbortController();
    void loadPredictions(controller.signal);
    return () => controller.abort();
  }, [loadPredictions, reloadNonce]);

  // Refresh predictions after a live leaderboard update or when WebSocket returns to "live"
  useEffect(() => {
    const prev = prevRefreshSignalRef.current;
    prevRefreshSignalRef.current = {
      matchId,
      lbVersion: stream.leaderboardVersion,
      connectionStatus,
    };
    if (prev.matchId !== matchId) {
      setSelectedBucket(null);
      setSubmitError(null);
      setStatusNotice(null);
      prevOpenWindowRef.current = null;
      return undefined;
    }
    if (
      user &&
      token &&
      (stream.leaderboardVersion > prev.lbVersion ||
        (prev.connectionStatus !== 'live' && connectionStatus === 'live'))
    ) {
      const controller = new AbortController();
      void loadPredictions(controller.signal);
      return () => controller.abort();
    }
    return undefined;
  }, [matchId, stream.leaderboardVersion, connectionStatus, user, token, loadPredictions]);

  // Detect live over-window advance and notify if user had an unsubmitted selection
  useEffect(() => {
    if (!openPrediction || !openWindowKey) {
      return;
    }
    const label = `Innings ${openPrediction.innings}, Over ${openPrediction.over}`;
    const prev = prevOpenWindowRef.current;
    if (prev && prev.key !== openWindowKey) {
      if (selectedBucketRef.current !== null) {
        setSelectedBucket(null);
        setStatusNotice(
          `${prev.label} is now locked. Predictions are now open for ${label}.`
        );
      } else {
        setSubmitError(null);
      }
    }
    prevOpenWindowRef.current = { key: openWindowKey, label };
  }, [openPrediction, openWindowKey]);

  const currentPrediction = useMemo(() => {
    if (!openPrediction) return null;
    return (
      predictions.find(
        (p) =>
          p.cycle === openPrediction.cycle &&
          p.innings === openPrediction.innings &&
          p.over === openPrediction.over
      ) ?? null
    );
  }, [predictions, openPrediction]);

  const totalPoints = useMemo(() => {
    return predictions.reduce((sum, p) => {
      if (p.scored && !p.void && typeof p.points === 'number') {
        return sum + p.points;
      }
      return sum;
    }, 0);
  }, [predictions]);

  const canInteractWithBuckets = Boolean(user && token && openPrediction && !currentPrediction && !submitting);

  const handleRadioKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!canInteractWithBuckets) return;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % BUCKET_OPTIONS.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + BUCKET_OPTIONS.length) % BUCKET_OPTIONS.length;
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      setSelectedBucket(BUCKET_OPTIONS[index].value);
      setSubmitError(null);
      return;
    }
    if (nextIndex !== null) {
      event.preventDefault();
      setSelectedBucket(BUCKET_OPTIONS[nextIndex].value);
      setSubmitError(null);
      radioRefs.current[nextIndex]?.focus();
    }
  };

  const handleConfirm = async () => {
    if (!user || !token || !openPrediction || !selectedBucket || currentPrediction || submitting) {
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    setStatusNotice(null);

    try {
      const res = await submitPrediction(
        matchId,
        {
          innings: openPrediction.innings,
          over: openPrediction.over,
          bucket: selectedBucket,
        },
        token
      );
      setPredictions((prev) => {
        const filtered = prev.filter((p) => p.id !== res.prediction.id);
        return [res.prediction, ...filtered];
      });
      setSelectedBucket(null);
      setStatusNotice(
        `Prediction confirmed: ${formatBucketLabel(res.prediction.bucket)} for Innings ${res.prediction.innings}, Over ${res.prediction.over}.`
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setSubmitError(err.message);
        setSelectedBucket(null);
        // Sync user's stored predictions so duplicate/locked UI updates accurately
        void loadPredictions();
      } else if (err instanceof ApiError && err.status === 401) {
        setSubmitError('Please sign in again to submit your prediction.');
      } else {
        setSubmitError(
          err instanceof ApiError ? err.message : 'Unable to save prediction. Please try again.'
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const badge = getConnectionBadgeVariant(connectionStatus);
  const activeScore = match ? getActiveInningsScore(match) : null;

  return (
    <div className="flex flex-col gap-5 md:gap-6">
      {/* Compact Live Match Strip */}
      <header className="bg-surface-container-high rounded-md border border-outline-variant/40 px-4 py-3 md:px-5 md:py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <StatusBadge variant={badge.variant} label={badge.label} compact />
          {match && activeScore ? (
            <span className="font-headline text-title-md md:text-title-lg text-on-surface tabular-nums truncate">
              {getTeamCode(match.battingTeam)} {activeScore.runs}/{activeScore.wickets}{' '}
              <span className="font-mono text-mono-md text-primary">
                ({activeScore.oversDisplay})
              </span>{' '}
              <span className="text-on-surface-variant font-body text-body-md">
                vs {getTeamCode(match.bowlingTeam)}
              </span>
            </span>
          ) : (
            <span className="font-body text-body-md text-on-surface-variant">
              {matchesLoading ? 'Loading live match…' : 'Match unavailable'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {match && activeScore ? (
            <span className="hidden sm:inline font-mono text-mono-sm text-on-surface-variant tabular-nums">
              CRR {activeScore.runRate.toFixed(2)} · CYCLE {match.cycle}
            </span>
          ) : null}
          <Button variant="secondary" onClick={onGoToMatch} className="px-3.5 py-1.5 text-label-sm">
            Match Centre
          </Button>
        </div>
      </header>

      {/* Page Title & Real User Points */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="font-headline text-headline-lg-mobile md:text-headline-lg text-on-surface">
            Over-by-Over Predictions
          </h1>
          <p className="font-body text-body-md text-on-surface-variant">
            Pick the runs bucket before the first ball is bowled. Exact: +10 pts · Adjacent: +3 pts.
          </p>
        </div>

        {user ? (
          <div className="flex items-center gap-3 px-4 py-2 rounded bg-surface-container border border-outline-variant/40">
            <span className="font-label text-label-sm text-on-surface-variant uppercase">
              Your Points
            </span>
            <span className="font-mono text-mono-lg text-primary tabular-nums">
              {totalPoints} pts
            </span>
          </div>
        ) : null}
      </div>

      {/* Match Load Error */}
      {matchesError ? (
        <ErrorBanner title="Could not load match data" message={matchesError} onRetry={onRetryMatches} />
      ) : null}

      {/* Initial Loading State */}
      {matchesLoading && !match ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6" aria-busy="true">
          <LoadingSkeleton className="lg:col-span-7 h-80 w-full" label="Loading open prediction" />
          <LoadingSkeleton className="lg:col-span-5 h-80 w-full" label="Loading prediction history" />
        </div>
      ) : null}

      {/* Main Split Content */}
      {match ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Active Prediction Card */}
          <section
            aria-labelledby="open-prediction-heading"
            className="lg:col-span-7 bg-surface-container-high rounded-lg border border-primary/40 p-5 md:p-6 flex flex-col gap-5"
          >
            <header className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <span className="font-mono text-mono-sm text-primary uppercase tabular-nums">
                  {openPrediction
                    ? currentPrediction
                      ? `PREDICTION LOCKED IN · CYCLE ${openPrediction.cycle}`
                      : `OPEN FOR ENTRY · CYCLE ${openPrediction.cycle}`
                    : 'WAITING FOR WINDOW'}
                </span>
                <h2
                  id="open-prediction-heading"
                  className="font-headline text-headline-md text-on-surface"
                >
                  {openPrediction
                    ? `Innings ${openPrediction.innings}, Over ${openPrediction.over}`
                    : 'Open over unavailable'}
                </h2>
              </div>

              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-label text-label-sm uppercase whitespace-nowrap ${
                  currentPrediction
                    ? 'bg-primary/20 text-primary border border-primary/40'
                    : openPrediction
                      ? 'bg-surface-container-lowest text-tertiary border border-tertiary/50'
                      : 'bg-surface-container-highest text-on-surface-variant'
                }`}
              >
                <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
                  {currentPrediction ? 'check_circle' : openPrediction ? 'bolt' : 'lock'}
                </span>
                <span>
                  {currentPrediction ? 'SUBMITTED' : openPrediction ? 'OPEN' : 'LOCKED'}
                </span>
              </span>
            </header>

            <p className="font-body text-body-md text-on-surface-variant">
              {match.bowler} bowling · {match.striker} &amp; {match.nonStriker} batting · Scoring counts all runs including extras.
            </p>

            {/* Not Logged In Banner */}
            {!user ? (
              <div
                role="status"
                className="bg-surface-container rounded-md border border-outline-variant/50 p-4 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <span
                    className="material-symbols-outlined text-[20px] text-secondary shrink-0 mt-0.5"
                    aria-hidden="true"
                  >
                    lock
                  </span>
                  <div className="flex flex-col gap-0.5">
                    <span className="font-title text-label-lg text-on-surface">
                      Sign in to predict
                    </span>
                    <span className="font-body text-body-md text-on-surface-variant">
                      You need an account to lock in over predictions and appear on the leaderboard.
                    </span>
                  </div>
                </div>
                <Button variant="primary" onClick={onSignInClick} className="shrink-0">
                  Sign In
                </Button>
              </div>
            ) : null}

            {/* Already Predicted Panel */}
            {user && currentPrediction ? (
              <div
                role="status"
                className="bg-primary/10 rounded-md border border-primary/40 p-4 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <span
                    className="material-symbols-outlined text-[20px] text-primary shrink-0 mt-0.5"
                    aria-hidden="true"
                  >
                    verified
                  </span>
                  <div className="flex flex-col gap-0.5">
                    <span className="font-title text-label-lg text-on-surface">
                      Already predicted for Innings {currentPrediction.innings}, Over {currentPrediction.over}
                    </span>
                    <span className="font-body text-body-md text-on-surface-variant">
                      Your pick:{' '}
                      <strong className="font-mono text-mono-md text-primary">
                        {formatBucketLabel(currentPrediction.bucket)}
                      </strong>
                      . One prediction per over is allowed.
                    </span>
                  </div>
                </div>
                <span
                  className={`inline-flex items-center px-2.5 py-1 rounded font-label text-label-sm uppercase whitespace-nowrap ${
                    formatPredictionOutcome(currentPrediction).className
                  }`}
                >
                  {formatPredictionOutcome(currentPrediction).label}
                </span>
              </div>
            ) : null}

            {/* Status Notice (confirmation / live over transition) */}
            {statusNotice ? (
              <div
                role="status"
                aria-live="polite"
                className="bg-surface-container rounded-md border border-primary/40 px-4 py-3 flex items-center gap-2.5 text-on-surface"
              >
                <span className="material-symbols-outlined text-[18px] text-primary shrink-0" aria-hidden="true">
                  info
                </span>
                <span className="font-body text-body-md">{statusNotice}</span>
              </div>
            ) : null}

            {/* Submit / Validation / Lock Error */}
            {submitError ? (
              <div
                role="alert"
                className="bg-error-container/30 rounded-md border border-error/50 px-4 py-3 flex items-center gap-2.5"
              >
                <span className="material-symbols-outlined text-[18px] text-error shrink-0" aria-hidden="true">
                  error
                </span>
                <span className="font-body text-body-md text-error">{submitError}</span>
              </div>
            ) : null}

            {/* 3 Selectable Bucket Buttons */}
            <div
              role="radiogroup"
              aria-label={
                openPrediction
                  ? `Runs bucket for Innings ${openPrediction.innings}, Over ${openPrediction.over}`
                  : 'Runs bucket'
              }
              className="grid grid-cols-3 gap-3 md:gap-4"
            >
              {BUCKET_OPTIONS.map((option, index) => {
                const isSelected = currentPrediction
                  ? currentPrediction.bucket === option.value
                  : selectedBucket === option.value;
                const isTabStop =
                  selectedBucket === null
                    ? index === 0
                    : selectedBucket === option.value;

                return (
                  <button
                    key={option.value}
                    ref={(el) => {
                      radioRefs.current[index] = el;
                    }}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    aria-label={`Predict ${option.value} runs (${option.description})`}
                    disabled={!canInteractWithBuckets}
                    tabIndex={canInteractWithBuckets ? (isTabStop ? 0 : -1) : -1}
                    onClick={() => {
                      if (!canInteractWithBuckets) return;
                      setSelectedBucket(option.value);
                      setSubmitError(null);
                    }}
                    onKeyDown={(e) => handleRadioKeyDown(e, index)}
                    className={`p-4 md:p-5 rounded-md border flex flex-col items-center justify-center gap-1.5 text-center transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-container-high ${
                      isSelected
                        ? 'bg-primary/15 border-primary ring-1 ring-primary/40 text-primary'
                        : 'bg-surface-container border-outline-variant/50 text-on-surface hover:border-primary/60 hover:bg-surface-bright'
                    } ${
                      !canInteractWithBuckets && !isSelected
                        ? 'opacity-60 cursor-not-allowed'
                        : !canInteractWithBuckets
                          ? 'cursor-default'
                          : ''
                    }`}
                  >
                    <span className="font-display text-display-md-mobile md:text-display-md tabular-nums">
                      {option.label}
                    </span>
                    <span className="font-label text-label-sm text-on-surface-variant">
                      {option.description}
                    </span>
                    <span className="font-mono text-mono-sm text-secondary">runs</span>
                  </button>
                );
              })}
            </div>

            {/* Action Footer */}
            <div className="pt-4 border-t border-outline-variant/40 flex flex-wrap items-center justify-between gap-3">
              <span className="font-body text-body-md text-on-surface-variant">
                {selectedBucket && !currentPrediction
                  ? `Selected: ${formatBucketLabel(selectedBucket)}`
                  : currentPrediction
                    ? `Locked in for Cycle ${currentPrediction.cycle}`
                    : 'Choose a runs bucket above'}
              </span>

              <div className="flex items-center gap-3 w-full sm:w-auto">
                <Button
                  variant="with-icon"
                  icon="check_circle"
                  onClick={() => void handleConfirm()}
                  disabled={!canInteractWithBuckets || selectedBucket === null}
                  className="w-full sm:w-auto"
                >
                  {submitting ? 'Submitting…' : 'Confirm Prediction'}
                </Button>
              </div>
            </div>
          </section>

          {/* User Prediction History Panel */}
          <section
            aria-labelledby="your-predictions-heading"
            className="lg:col-span-5 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between gap-3">
              <h2
                id="your-predictions-heading"
                className="font-headline text-headline-md text-on-surface"
              >
                Your Predictions
              </h2>
              <button
                type="button"
                onClick={onGoToLeaderboard}
                className="font-label text-label-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded px-1"
              >
                View Leaderboard
              </button>
            </div>

            {!user ? (
              <EmptyState
                icon="person"
                title="Sign in to view history"
                description="Your submitted and scored predictions for this match will appear here after you sign in."
                actionLabel="Sign In"
                onAction={onSignInClick}
              />
            ) : predictionsLoading && predictions.length === 0 ? (
              <div className="flex flex-col gap-3" aria-busy="true">
                <LoadingSkeleton className="h-16 w-full" label="Loading predictions" />
                <LoadingSkeleton className="h-16 w-full" label="Loading predictions" />
              </div>
            ) : predictionsError ? (
              <ErrorBanner
                title="Could not load predictions"
                message={predictionsError}
                onRetry={() => setReloadNonce((n) => n + 1)}
              />
            ) : predictions.length === 0 ? (
              <EmptyState
                icon="bolt"
                title="No predictions yet"
                description="Pick a bucket for the open over to start earning points on the live leaderboard."
              />
            ) : (
              <Card className="p-0 overflow-hidden">
                <ul className="divide-y divide-outline-variant/30" aria-label="Submitted predictions">
                  {predictions.map((p) => {
                    const outcome = formatPredictionOutcome(p);
                    return (
                      <li
                        key={p.id}
                        className="px-4 py-3.5 flex items-center justify-between gap-3"
                      >
                        <div className="flex flex-col gap-0.5 min-w-0">
                          <span className="font-title text-title-md text-on-surface tabular-nums">
                            Innings {p.innings}, Over {p.over}
                          </span>
                          <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                            Cycle {p.cycle} · Pick: {formatBucketLabel(p.bucket)}
                          </span>
                        </div>
                        <span
                          className={`inline-flex items-center px-2.5 py-1 rounded font-label text-label-sm whitespace-nowrap shrink-0 tabular-nums ${outcome.className}`}
                        >
                          {outcome.label}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
