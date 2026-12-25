import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  fetchMatches,
  fetchSimulationRequestStatus,
  triggerSimulateBall,
} from '../lib/api';
import {
  clearPendingSimulation,
  createSimulationRequestId,
  readPendingSimulations,
  subscribePendingSimulations,
  writePendingSimulation,
  type PendingSimulationRecord,
} from '../lib/pendingSimulation';
import {
  formatEconomy,
  formatFactualDelivery,
  formatOversFromLegalBalls,
  formatStrikeRate,
  getActiveInningsScore,
  getBallChipInfo,
  getMatchStatusSummary,
  getTeamCode,
  getTeamInningsScore,
} from '../lib/cricket';
import type { ConnectionStatus } from '../hooks/useMatchSocket';
import type { MatchStreamState } from '../lib/matchStream';
import type { PublicUser, SerializedBall, SerializedMatch } from '../types/api';
import { BallChip, PendingBallSlot, StatusBadge, type StatusBadgeVariant } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { EmptyState, ErrorBanner, LoadingSkeleton } from '../components/ui/States';
import { Tabs } from '../components/ui/Tabs';

interface LiveMatchCentrePageProps {
  matchId: string;
  stream: MatchStreamState;
  connectionStatus: ConnectionStatus;
  reconnectAttempt: number;
  connectionError: string | null;
  onRetryConnection: () => void;
  onRetryHistory?: () => void;
  matchesLoading: boolean;
  matchesError: string | null;
  onRetryMatches: () => void;
  user: PublicUser | null;
  token: string | null;
  onMatchUpdated: (match: SerializedMatch) => void;
  onAuthoritativeSnapshot?: (match: SerializedMatch, expectedRollbackEpoch: number) => void;
}

const MATCH_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'scorecard', label: 'Scorecard' },
];

function getConnectionBadge(
  status: ConnectionStatus,
  seq: number
): { variant: StatusBadgeVariant; label: string } {
  switch (status) {
    case 'live':
      return { variant: 'live', label: `LIVE · SEQ #${seq}` };
    case 'replaying':
      return { variant: 'replaying', label: 'SYNCING REPLAY' };
    case 'reconnecting':
      return { variant: 'reconnecting', label: 'RECONNECTING' };
    case 'offline':
      return { variant: 'offline', label: 'OFFLINE' };
    case 'connecting':
    default:
      return { variant: 'replaying', label: 'CONNECTING' };
  }
}

function getOverBalls(
  balls: SerializedBall[],
  cycle: number,
  innings: 1 | 2,
  over: number
): SerializedBall[] {
  return balls.filter((b) => b.cycle === cycle && b.innings === innings && b.over === over);
}

function getDeliveryRuns(ball: SerializedBall): number {
  return ball.batterRuns + ball.extraRuns;
}

function isDefiniteRejection(err: unknown): err is ApiError {
  return (
    err instanceof ApiError &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 408 &&
    err.status !== 409 &&
    err.status !== 429
  );
}

function buildPendingWarningMessage(records: PendingSimulationRecord[]): string {
  const head = records[0];
  if (records.length > 1) {
    return `${records.length} simulation requests are still unconfirmed (checking ${head.requestId.slice(0, 8)}… first). Simulation stays disabled until all outcomes are confirmed.`;
  }
  return `A previous simulation request (${head.requestId.slice(0, 8)}…) is still unconfirmed. Checking authoritative request status…`;
}

export function LiveMatchCentrePage({
  matchId,
  stream,
  connectionStatus,
  reconnectAttempt,
  connectionError,
  onRetryConnection,
  onRetryHistory,
  matchesLoading,
  matchesError,
  onRetryMatches,
  user,
  token,
  onMatchUpdated,
  onAuthoritativeSnapshot,
}: LiveMatchCentrePageProps) {
  const [activeTab, setActiveTab] = useState<'overview' | 'scorecard'>('overview');
  const [simulating, setSimulating] = useState(false);
  const [simReconciling, setSimReconciling] = useState(false);
  const [simPendingList, setSimPendingList] = useState<PendingSimulationRecord[]>(() =>
    readPendingSimulations(matchId)
  );
  const activePending = simPendingList[0] ?? null;
  const [simFeedback, setSimFeedback] = useState<{
    kind: 'ok' | 'error' | 'warning';
    message: string;
  } | null>(() => {
    const persisted = readPendingSimulations(matchId);
    if (persisted.length === 0) return null;
    return {
      kind: 'warning',
      message: buildPendingWarningMessage(persisted),
    };
  });

  const isMountedRef = useRef(true);
  const activeMatchIdRef = useRef(matchId);
  const rollbackEpochRef = useRef(stream.rollbackEpoch);
  rollbackEpochRef.current = stream.rollbackEpoch;
  const simRequestIdRef = useRef(0);
  const simulatingRef = useRef(false);
  const activeReconcileRef = useRef<{
    controller: AbortController;
    matchId: string;
    requestId: string;
    runId: number;
  } | null>(null);
  const reconcileRunIdRef = useRef(0);
  const reconciledOnLoadKeyRef = useRef<string | null>(null);

  const isAdmin = user?.role === 'admin' && Boolean(token);

  function abortActiveReconciliation(clearState = true): void {
    reconcileRunIdRef.current += 1;
    const active = activeReconcileRef.current;
    if (active) {
      activeReconcileRef.current = null;
      active.controller.abort();
      if (clearState && isMountedRef.current) {
        setSimReconciling(false);
      }
    }
  }

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortActiveReconciliation(false);
    };
  }, []);

  useEffect(() => {
    activeMatchIdRef.current = matchId;
    simRequestIdRef.current += 1;
    abortActiveReconciliation(false);
    reconciledOnLoadKeyRef.current = null;
    simulatingRef.current = false;
    const persisted = readPendingSimulations(matchId);
    setSimulating(false);
    setSimReconciling(false);
    setSimPendingList(persisted);
    setSimFeedback(
      persisted.length > 0
        ? {
            kind: 'warning',
            message: buildPendingWarningMessage(persisted),
          }
        : null
    );
  }, [matchId]);

  useEffect(() => {
    return subscribePendingSimulations(matchId, (records) => {
      if (!isMountedRef.current || activeMatchIdRef.current !== matchId) {
        return;
      }
      const activeReconcile = activeReconcileRef.current;
      const invalidatedActiveReconcile = Boolean(
        activeReconcile &&
          activeReconcile.matchId === matchId &&
          !records.some((r) => r.requestId === activeReconcile.requestId)
      );
      if (invalidatedActiveReconcile) {
        abortActiveReconciliation(true);
      }
      if (
        reconciledOnLoadKeyRef.current &&
        reconciledOnLoadKeyRef.current.startsWith(`${matchId}:`) &&
        !records.some((r) => `${matchId}:${r.requestId}` === reconciledOnLoadKeyRef.current)
      ) {
        reconciledOnLoadKeyRef.current = null;
      }
      setSimPendingList(records);
      if (simulatingRef.current && !invalidatedActiveReconcile) {
        return;
      }
      if (records.length > 0) {
        setSimFeedback({
          kind: 'warning',
          message: buildPendingWarningMessage(records),
        });
      } else {
        setSimFeedback((prev) => (prev?.kind === 'warning' ? null : prev));
      }
    });
  }, [matchId]);

  useEffect(() => {
    if (
      !isAdmin ||
      !token ||
      simulating ||
      simulatingRef.current ||
      !activePending ||
      activePending.matchId !== matchId
    ) {
      return;
    }
    const key = `${matchId}:${activePending.requestId}`;
    if (reconciledOnLoadKeyRef.current === key) {
      return;
    }
    reconciledOnLoadKeyRef.current = key;
    void reconcilePendingSimulation(activePending, simRequestIdRef.current);
  }, [isAdmin, token, simulating, activePending, matchId]);

  const match = stream.match;
  const balls = stream.balls;

  const currentCycleBalls = useMemo(() => {
    if (!match) return [];
    return balls.filter((b) => b.cycle === match.cycle);
  }, [balls, match]);

  const currentOverBalls = useMemo(() => {
    if (!match) return [];
    return getOverBalls(balls, match.cycle, match.innings, match.over);
  }, [balls, match]);

  const previousOverBalls = useMemo(() => {
    if (!match || match.over <= 1) return [];
    return getOverBalls(balls, match.cycle, match.innings, match.over - 1);
  }, [balls, match]);

  const cycleSummary = useMemo(() => {
    let fours = 0;
    let sixes = 0;
    let wickets = 0;
    for (const ball of currentCycleBalls) {
      if (ball.batterRuns === 4 && ball.extraType !== 'wide') fours += 1;
      if (ball.batterRuns === 6 && ball.extraType !== 'wide') sixes += 1;
      if (ball.wicket) wickets += 1;
    }
    return { fours, sixes, wickets, count: currentCycleBalls.length };
  }, [currentCycleBalls]);

  const newestFirstBalls = useMemo(
    () => [...currentCycleBalls].reverse().slice(0, 60),
    [currentCycleBalls]
  );

  function emitMatchSnapshot(updated: SerializedMatch, expectedRollbackEpoch: number): void {
    if (rollbackEpochRef.current !== expectedRollbackEpoch) {
      return;
    }
    if (onAuthoritativeSnapshot) {
      onAuthoritativeSnapshot(updated, expectedRollbackEpoch);
    } else {
      onMatchUpdated(updated);
    }
  }

  async function reconcilePendingSimulation(
    record: PendingSimulationRecord,
    reqId: number
  ) {
    const startRollbackEpoch = rollbackEpochRef.current;
    abortActiveReconciliation(false);
    const controller = new AbortController();
    const runId = ++reconcileRunIdRef.current;
    activeReconcileRef.current = {
      controller,
      matchId: record.matchId,
      requestId: record.requestId,
      runId,
    };
    setSimReconciling(true);

    const isStale = () =>
      !isMountedRef.current ||
      activeMatchIdRef.current !== record.matchId ||
      simRequestIdRef.current !== reqId ||
      controller.signal.aborted ||
      activeReconcileRef.current?.runId !== runId ||
      !readPendingSimulations(record.matchId).some((r) => r.requestId === record.requestId);

    try {
      if (token) {
        try {
          const statusRes = await fetchSimulationRequestStatus(
            record.matchId,
            record.requestId,
            token,
            controller.signal
          );
          if (isStale()) {
            return;
          }
          if (statusRes.status === 'committed') {
            clearPendingSimulation(record.matchId, record.requestId);
            const remaining = readPendingSimulations(record.matchId);
            setSimPendingList(remaining);
            emitMatchSnapshot(statusRes.match, startRollbackEpoch);
            if (remaining.length > 0) {
              setSimFeedback({
                kind: 'warning',
                message: `Confirmed delivery seq #${statusRes.ball.seq} (${statusRes.ball.over}.${statusRes.ball.ballInOver}), but ${remaining.length} other simulation request${remaining.length === 1 ? '' : 's'} remain unconfirmed.`,
              });
            } else {
              setSimFeedback({
                kind: 'ok',
                message: `Confirmed delivery seq #${statusRes.ball.seq} (${statusRes.ball.over}.${statusRes.ball.ballInOver}).`,
              });
            }
            return;
          }
          emitMatchSnapshot(statusRes.match, startRollbackEpoch);
          const otherCount = readPendingSimulations(record.matchId).filter(
            (r) => r.requestId !== record.requestId
          ).length;
          const otherSuffix =
            otherCount > 0
              ? ` (${otherCount} more unconfirmed request${otherCount === 1 ? '' : 's'} remain for this match.)`
              : '';
          if (statusRes.status === 'pending') {
            setSimFeedback({
              kind: 'warning',
              message: `Simulation request (${record.requestId.slice(0, 8)}…) is still processing on the server. Simulation stays disabled until its outcome is confirmed.${otherSuffix}`,
            });
            return;
          }
          const advanced =
            statusRes.match.cycle > record.preSubmitCycle ||
            statusRes.match.seq > record.preSubmitSeq;
          setSimFeedback({
            kind: 'warning',
            message: advanced
              ? `Simulation request (${record.requestId.slice(0, 8)}…) is not confirmed on the server even though match state advanced from seq #${record.preSubmitSeq} to seq #${statusRes.match.seq}. You can safely retry the pending request using the same request ID.${otherSuffix}`
              : `Simulation request (${record.requestId.slice(0, 8)}…) is not confirmed on the server (currently seq #${statusRes.match.seq}). It may not have reached the server or may have rolled back. You can safely retry the pending request using the same request ID.${otherSuffix}`,
          });
          return;
        } catch {
          if (isStale()) {
            return;
          }
          // Fall back to authoritative match snapshot check if status endpoint is unavailable.
        }
      }

      const data = await fetchMatches(controller.signal);
      if (isStale()) {
        return;
      }
      const latest = data.matches.find((m) => m.id === record.matchId);
      if (latest) {
        emitMatchSnapshot(latest, startRollbackEpoch);
        const advanced =
          latest.cycle > record.preSubmitCycle || latest.seq > record.preSubmitSeq;
        setSimFeedback({
          kind: 'warning',
          message: advanced
            ? `Simulation response was lost; this request's outcome could not be confirmed directly. Authoritative match state has advanced from seq #${record.preSubmitSeq} to seq #${latest.seq}. Simulation stays disabled to prevent a duplicate delivery.`
            : `Simulation response was lost; the original request may still commit on the server. Authoritative match state is currently seq #${latest.seq}, which does not prove the request failed. Simulation stays disabled to prevent a duplicate delivery.`,
        });
      } else {
        setSimFeedback({
          kind: 'warning',
          message:
            'Simulation response was lost and authoritative match state could not be verified. The original request may still have been committed on the server. Simulation stays disabled to prevent a duplicate delivery.',
        });
      }
    } catch {
      if (isStale()) {
        return;
      }
      setSimFeedback({
        kind: 'warning',
        message:
          'Simulation response was lost and authoritative match state could not be verified. The original request may still have been committed on the server. Simulation stays disabled to prevent a duplicate delivery.',
      });
    } finally {
      if (activeReconcileRef.current?.runId === runId) {
        activeReconcileRef.current = null;
        if (isMountedRef.current) {
          setSimReconciling(false);
        }
      }
    }
  }

  async function handleSimulate() {
    if (!token || !match || match.id !== matchId || activePending) return;
    const targetMatchId = match.id;
    const existingPending = readPendingSimulations(targetMatchId);
    if (existingPending.length > 0) {
      const reqId = ++simRequestIdRef.current;
      reconciledOnLoadKeyRef.current = `${targetMatchId}:${existingPending[0].requestId}`;
      setSimPendingList(existingPending);
      setSimFeedback({
        kind: 'warning',
        message: buildPendingWarningMessage(existingPending),
      });
      await reconcilePendingSimulation(existingPending[0], reqId);
      return;
    }

    const record: PendingSimulationRecord = {
      matchId: targetMatchId,
      requestId: createSimulationRequestId(),
      preSubmitSeq: match.seq,
      preSubmitCycle: match.cycle,
      createdAt: new Date().toISOString(),
    };
    const reqId = ++simRequestIdRef.current;
    const startRollbackEpoch = rollbackEpochRef.current;
    simulatingRef.current = true;
    const persisted = writePendingSimulation(record);
    if (!persisted) {
      simulatingRef.current = false;
      setSimFeedback({
        kind: 'error',
        message:
          'Could not persist the simulation request locally (browser storage is unavailable or full). The request was not submitted to prevent an unrecoverable duplicate delivery.',
      });
      return;
    }
    setSimulating(true);
    setSimFeedback(null);
    try {
      const res = await triggerSimulateBall(targetMatchId, token, record.requestId);
      clearPendingSimulation(targetMatchId, record.requestId);
      if (
        !isMountedRef.current ||
        activeMatchIdRef.current !== targetMatchId ||
        simRequestIdRef.current !== reqId
      ) {
        return;
      }
      const remaining = readPendingSimulations(targetMatchId);
      setSimPendingList(remaining);
      emitMatchSnapshot(res.match, startRollbackEpoch);
      if (remaining.length > 0) {
        setSimFeedback({
          kind: 'warning',
          message: `Delivered seq #${res.ball.seq} (${res.ball.over}.${res.ball.ballInOver}), but ${remaining.length} other simulation request${remaining.length === 1 ? '' : 's'} remain unconfirmed.`,
        });
      } else {
        setSimFeedback({
          kind: 'ok',
          message: res.replayed
            ? `Confirmed delivery seq #${res.ball.seq} (${res.ball.over}.${res.ball.ballInOver}).`
            : `Delivered seq #${res.ball.seq} (${res.ball.over}.${res.ball.ballInOver}).`,
        });
      }
    } catch (err) {
      if (isDefiniteRejection(err)) {
        clearPendingSimulation(targetMatchId, record.requestId);
        if (
          !isMountedRef.current ||
          activeMatchIdRef.current !== targetMatchId ||
          simRequestIdRef.current !== reqId
        ) {
          return;
        }
        const remaining = readPendingSimulations(targetMatchId);
        setSimPendingList(remaining);
        if (remaining.length > 0) {
          setSimFeedback({
            kind: 'warning',
            message: buildPendingWarningMessage(remaining),
          });
        } else {
          setSimFeedback({ kind: 'error', message: err.message });
        }
      } else {
        if (
          !isMountedRef.current ||
          activeMatchIdRef.current !== targetMatchId ||
          simRequestIdRef.current !== reqId
        ) {
          return;
        }
        const current = readPendingSimulations(targetMatchId);
        reconciledOnLoadKeyRef.current = `${targetMatchId}:${record.requestId}`;
        setSimPendingList(current);
        setSimFeedback({
          kind: 'warning',
          message:
            err instanceof ApiError && err.status === 409
              ? `Simulation request (${record.requestId.slice(0, 8)}…) could not be confirmed (${err.message}). Checking authoritative request status…`
              : 'Simulation response was lost; the server may have committed the delivery. Checking authoritative match state…',
        });
        await reconcilePendingSimulation(record, reqId);
      }
    } finally {
      if (isMountedRef.current && simRequestIdRef.current === reqId) {
        simulatingRef.current = false;
        setSimulating(false);
      }
    }
  }

  async function handleRetryPendingSimulation() {
    if (!token || !activePending || activePending.matchId !== matchId) return;
    const record = activePending;
    const reqId = ++simRequestIdRef.current;
    const startRollbackEpoch = rollbackEpochRef.current;
    abortActiveReconciliation(true);
    simulatingRef.current = true;
    setSimulating(true);
    setSimFeedback({
      kind: 'warning',
      message: `Retrying pending simulation request (${record.requestId.slice(0, 8)}…) idempotently…`,
    });
    try {
      const res = await triggerSimulateBall(record.matchId, token, record.requestId);
      clearPendingSimulation(record.matchId, record.requestId);
      if (
        !isMountedRef.current ||
        activeMatchIdRef.current !== record.matchId ||
        simRequestIdRef.current !== reqId
      ) {
        return;
      }
      const remaining = readPendingSimulations(record.matchId);
      setSimPendingList(remaining);
      emitMatchSnapshot(res.match, startRollbackEpoch);
      if (remaining.length > 0) {
        setSimFeedback({
          kind: 'warning',
          message: `Confirmed delivery seq #${res.ball.seq} (${res.ball.over}.${res.ball.ballInOver}), but ${remaining.length} other simulation request${remaining.length === 1 ? '' : 's'} remain unconfirmed.`,
        });
      } else {
        setSimFeedback({
          kind: 'ok',
          message: res.replayed
            ? `Confirmed previously committed delivery seq #${res.ball.seq} (${res.ball.over}.${res.ball.ballInOver}).`
            : `Delivered seq #${res.ball.seq} (${res.ball.over}.${res.ball.ballInOver}).`,
        });
      }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 400 || err.status === 404)) {
        clearPendingSimulation(record.matchId, record.requestId);
        if (
          !isMountedRef.current ||
          activeMatchIdRef.current !== record.matchId ||
          simRequestIdRef.current !== reqId
        ) {
          return;
        }
        const remaining = readPendingSimulations(record.matchId);
        setSimPendingList(remaining);
        if (remaining.length > 0) {
          setSimFeedback({
            kind: 'warning',
            message: buildPendingWarningMessage(remaining),
          });
        } else {
          setSimFeedback({ kind: 'error', message: err.message });
        }
        return;
      }
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        if (
          !isMountedRef.current ||
          activeMatchIdRef.current !== record.matchId ||
          simRequestIdRef.current !== reqId
        ) {
          return;
        }
        setSimFeedback({
          kind: 'warning',
          message: `Pending request (${record.requestId.slice(0, 8)}…) could not be confirmed yet: ${err.message}. Uncertainty remains active until its outcome is confirmed.`,
        });
        return;
      }
      if (
        !isMountedRef.current ||
        activeMatchIdRef.current !== record.matchId ||
        simRequestIdRef.current !== reqId
      ) {
        return;
      }
      setSimFeedback({
        kind: 'warning',
        message:
          err instanceof ApiError && err.status === 409
            ? `Pending request (${record.requestId.slice(0, 8)}…) could not be confirmed (${err.message}). Checking authoritative request status…`
            : `Pending request (${record.requestId.slice(0, 8)}…) could not be confirmed yet. Checking authoritative request status…`,
      });
      await reconcilePendingSimulation(record, reqId);
    } finally {
      if (isMountedRef.current && simRequestIdRef.current === reqId) {
        simulatingRef.current = false;
        setSimulating(false);
      }
    }
  }

  if (matchesLoading && !match) {
    return (
      <div className="flex flex-col gap-6" aria-busy="true">
        <LoadingSkeleton className="h-10 w-64" label="Loading match header" />
        <LoadingSkeleton className="h-56 w-full" label="Loading scoreboard" />
        <LoadingSkeleton className="h-72 w-full" label="Loading live commentary" />
      </div>
    );
  }

  if (!match && matchesError) {
    return <ErrorBanner title="Could not load match" message={matchesError} onRetry={onRetryMatches} />;
  }

  if (!match) {
    return (
      <EmptyState
        icon="sports_cricket"
        title="Match not found"
        description={`No match with id "${matchId}" was found on the server.`}
        actionLabel="Retry"
        onAction={onRetryMatches}
      />
    );
  }

  const activeScore = getActiveInningsScore(match);
  const battingCode = getTeamCode(match.battingTeam);
  const bowlingCode = getTeamCode(match.bowlingTeam);
  const bowlingInnings = getTeamInningsScore(match, match.bowlingTeam);
  const strikerStat = match.batterStats.find((b) => b.name === match.striker);
  const nonStrikerStat = match.batterStats.find((b) => b.name === match.nonStriker);
  const bowlerStat = match.bowlerStats.find((b) => b.name === match.bowler);
  const pendingSlots = Math.max(0, 6 - match.legalBallsInOver);
  const connBadge = getConnectionBadge(connectionStatus, match.seq);

  return (
    <div className="flex flex-col gap-5 md:gap-6">
      {/* Match Header & Connection Badge */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5 min-w-0">
          <h1 className="font-headline text-headline-lg-mobile md:text-headline-lg text-on-surface truncate">
            {match.title}
          </h1>
          <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
            MATCH ID: {match.id} · CYCLE {match.cycle}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <StatusBadge variant={connBadge.variant} label={connBadge.label} />
          {connectionStatus === 'reconnecting' || connectionStatus === 'offline' ? (
            <Button variant="secondary" onClick={onRetryConnection} className="py-1.5 px-3 text-label-sm">
              Reconnect Now
            </Button>
          ) : null}
          {isAdmin ? (
            <Button
              variant="with-icon"
              icon="play_arrow"
              disabled={simulating || simReconciling || activePending !== null}
              onClick={() => void handleSimulate()}
              className="py-2 px-4"
            >
              {simulating
                ? 'Delivering…'
                : simReconciling
                  ? 'Checking Status…'
                  : 'Simulate Next Ball'}
            </Button>
          ) : null}
        </div>
      </header>

      {/* Connection / Admin feedback banners */}
      {connectionStatus === 'reconnecting' ? (
        <div
          role="status"
          className="rounded-md bg-tertiary-container/20 border border-tertiary/50 px-4 py-2.5 flex items-center justify-between gap-3 text-tertiary font-body text-body-md"
        >
          <span>
            {connectionError ?? 'Connection lost.'} Reconnecting from seq #{stream.lastBallSeq}
            {reconnectAttempt > 0 ? ` (attempt ${reconnectAttempt})` : ''}…
          </span>
        </div>
      ) : null}

      {isAdmin && simFeedback ? (
        <div
          role={simFeedback.kind === 'error' || simFeedback.kind === 'warning' ? 'alert' : 'status'}
          className={`rounded-md px-4 py-2.5 font-body text-body-md border flex flex-wrap items-center justify-between gap-3 ${
            simFeedback.kind === 'error'
              ? 'bg-error-container/30 border-error/50 text-error'
              : simFeedback.kind === 'warning'
                ? 'bg-tertiary-container/20 border-tertiary/50 text-tertiary'
                : 'bg-primary/10 border-primary/40 text-primary'
          }`}
        >
          <span>{simFeedback.message}</span>
          {simFeedback.kind === 'warning' && activePending ? (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {isAdmin ? (
                <Button
                  variant="secondary"
                  disabled={simulating || simReconciling}
                  onClick={() => void handleRetryPendingSimulation()}
                  className="py-1 px-3 text-label-sm"
                >
                  Retry Pending Request
                </Button>
              ) : null}
              <Button
                variant="secondary"
                disabled={simulating || simReconciling}
                onClick={() =>
                  void reconcilePendingSimulation(activePending, simRequestIdRef.current)
                }
                className="py-1 px-3 text-label-sm"
              >
                Refresh Match State
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Scoreboard Centrepiece */}
      <section
        aria-label="Live Scoreboard"
        className="bg-surface-container-high rounded-lg border border-outline-variant/50 p-4 md:p-6 flex flex-col gap-5 md:gap-6"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-center">
          {/* Batting Team */}
          <div className="lg:col-span-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-12 h-12 md:w-14 md:h-14 rounded-md bg-secondary-container text-on-secondary-container flex items-center justify-center shrink-0 font-headline text-title-md md:text-title-lg">
                {battingCode}
              </div>
              <div className="flex flex-col min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-headline text-headline-md md:text-headline-lg text-on-surface truncate">
                    {match.battingTeam}
                  </span>
                  <span className="px-2 py-0.5 rounded-sm bg-primary/20 text-primary font-mono text-mono-sm uppercase shrink-0">
                    Batting
                  </span>
                </div>
                <span className="font-body text-body-md text-on-surface-variant">
                  {match.innings === 1
                    ? '1st Innings'
                    : `2nd Innings${match.target !== null ? ` · Chasing ${match.target}` : ''}`}
                </span>
              </div>
            </div>
            <div className="flex flex-col items-end shrink-0">
              <span className="font-display text-display-lg-mobile md:text-display-lg text-on-surface tabular-nums">
                {activeScore.runs}/{activeScore.wickets}
              </span>
              <span className="font-mono text-mono-md md:text-mono-lg text-primary tabular-nums">
                {activeScore.oversDisplay} ov
              </span>
            </div>
          </div>

          {/* Center Match Status & Real Rates */}
          <div className="lg:col-span-3 flex flex-col items-center justify-center gap-2 px-4 py-3 rounded-md bg-surface-container border border-outline-variant/40 text-center">
            <span className="font-title text-title-md text-primary">
              {getMatchStatusSummary(match)}
            </span>
            <div className="flex flex-wrap items-center justify-center gap-3 font-mono text-mono-sm text-on-surface-variant tabular-nums">
              <span>
                CRR <strong className="text-on-surface">{activeScore.runRate.toFixed(2)}</strong>
              </span>
              <span>
                OV{' '}
                <strong className="text-tertiary">
                  {activeScore.oversDisplay}
                </strong>
              </span>
              {match.target !== null ? (
                <span>
                  TGT <strong className="text-secondary">{match.target}</strong>
                </span>
              ) : null}
            </div>
          </div>

          {/* Bowling Team */}
          <div className="lg:col-span-4 flex items-center justify-between gap-4">
            <div className="flex flex-col items-start">
              {bowlingInnings.hasBatted ? (
                <>
                  <span className="font-headline text-headline-md text-on-surface-variant tabular-nums">
                    {bowlingInnings.score.runs}/{bowlingInnings.score.wickets}
                  </span>
                  <span className="font-mono text-mono-md text-on-surface-variant tabular-nums">
                    {bowlingInnings.score.oversDisplay} ov
                  </span>
                </>
              ) : (
                <span className="font-mono text-mono-sm text-on-surface-variant">Yet to bat</span>
              )}
            </div>
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="flex flex-col items-end min-w-0">
                <span className="font-headline text-headline-md text-on-surface truncate">
                  {match.bowlingTeam}
                </span>
                <span className="font-body text-body-md text-on-surface-variant">
                  {bowlingInnings.hasBatted ? '1st Innings' : 'Bowling'}
                </span>
              </div>
              <div className="w-12 h-12 md:w-14 md:h-14 rounded-md bg-tertiary-container text-on-tertiary-container flex items-center justify-center shrink-0 font-headline text-title-md md:text-title-lg">
                {bowlingCode}
              </div>
            </div>
          </div>
        </div>

        {/* Active Batters & Bowler Strip */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-4 pt-4 border-t border-outline-variant/40">
          <div className="flex items-center justify-between gap-2 px-4 py-2.5 rounded bg-surface-container border border-outline-variant/30">
            <span className="font-title text-title-md text-on-surface truncate">
              {match.striker}*
            </span>
            <span className="font-mono text-mono-md text-primary tabular-nums shrink-0">
              {strikerStat ? `${strikerStat.runs} (${strikerStat.balls})` : '0 (0)'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 px-4 py-2.5 rounded bg-surface-container border border-outline-variant/30">
            <span className="font-title text-title-md text-on-surface truncate">
              {match.nonStriker}
            </span>
            <span className="font-mono text-mono-md text-on-surface tabular-nums shrink-0">
              {nonStrikerStat ? `${nonStrikerStat.runs} (${nonStrikerStat.balls})` : '0 (0)'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 px-4 py-2.5 rounded bg-surface-container border border-outline-variant/30">
            <span className="font-title text-title-md text-on-surface-variant truncate">
              {match.bowler}
            </span>
            <span className="font-mono text-mono-md text-secondary tabular-nums shrink-0">
              {bowlerStat
                ? `${formatOversFromLegalBalls(bowlerStat.legalBalls)}-${bowlerStat.runsConceded}-${bowlerStat.wickets}`
                : '0.0-0-0'}
            </span>
          </div>
        </div>
      </section>

      {/* Tabs Bar */}
      <Tabs
        idPrefix="match-centre"
        ariaLabel="Match centre sections"
        items={MATCH_TABS}
        activeId={activeTab}
        onChange={(id) => setActiveTab(id as 'overview' | 'scorecard')}
      />

      {/* Overview Tab Panel */}
      {activeTab === 'overview' ? (
        <div
          role="tabpanel"
          id="match-centre-panel-overview"
          aria-labelledby="match-centre-tab-overview"
          tabIndex={0}
          className="grid grid-cols-1 lg:grid-cols-12 gap-5 md:gap-6 focus:outline-none"
        >
          {/* Left: Over Timeline & Live Ball-by-Ball Feed */}
          <div className="lg:col-span-8 flex flex-col gap-4">
            {/* Over Timeline */}
            <Card variant="elevated" className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-title text-title-lg text-on-surface">
                  Recent Ball-by-Ball Timeline
                </h2>
                <span className="font-mono text-mono-sm text-primary tabular-nums">
                  OVER {match.over} ({match.currentOverRuns} RUN{match.currentOverRuns === 1 ? '' : 'S'})
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <div className="flex flex-wrap items-center gap-2 pr-4 border-r border-outline-variant/40">
                  <span className="font-mono text-mono-sm text-on-surface-variant">
                    OV {match.over}
                  </span>
                  {currentOverBalls.map((ball) => {
                    const chip = getBallChipInfo(ball);
                    return (
                      <BallChip
                        key={ball.seq}
                        label={chip.label}
                        variant={chip.variant}
                        ariaLabel={chip.ariaLabel}
                      />
                    );
                  })}
                  {Array.from({ length: pendingSlots }).map((_, i) => (
                    <PendingBallSlot key={`pending-${i}`} index={match.legalBallsInOver + i + 1} />
                  ))}
                </div>

                {previousOverBalls.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-mono-sm text-on-surface-variant">
                      OV {match.over - 1}
                    </span>
                    {previousOverBalls.map((ball) => {
                      const chip = getBallChipInfo(ball);
                      return (
                        <BallChip
                          key={ball.seq}
                          size="sm"
                          muted
                          label={chip.label}
                          variant={chip.variant}
                          ariaLabel={chip.ariaLabel}
                        />
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </Card>

            {/* Ball-by-Ball Feed */}
            <Card variant="elevated" className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-title text-title-lg text-on-surface">Live Ball Feed</h2>
                <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                  {currentCycleBalls.length} BALL{currentCycleBalls.length === 1 ? '' : 'S'} IN CYCLE
                </span>
              </div>

              {stream.historyStatus === 'recovering' ? (
                <div
                  role="status"
                  className="rounded-md bg-tertiary-container/20 border border-tertiary/50 px-3.5 py-2 font-body text-label-sm text-tertiary"
                >
                  Recovering retained ball history from the server…
                </div>
              ) : null}

              {stream.historyStatus === 'incomplete' ? (
                <div
                  role="alert"
                  className="rounded-md bg-tertiary-container/20 border border-tertiary/50 px-3.5 py-2 font-body text-label-sm text-tertiary flex flex-wrap items-center justify-between gap-2"
                >
                  <span>
                    Ball history after seq #{stream.lastBallSeq} is incomplete.
                    {stream.historyError ? ` ${stream.historyError}` : ''}
                  </span>
                  {onRetryHistory ? (
                    <Button
                      variant="secondary"
                      onClick={onRetryHistory}
                      className="py-1 px-2.5 text-label-sm"
                    >
                      Retry History
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {stream.historyStatus === 'truncated' && newestFirstBalls.length > 0 ? (
                <p className="font-body text-label-sm text-on-surface-variant">
                  {currentCycleBalls.some(
                    (b) => b.seq < (stream.historyTruncatedBeforeSeq ?? match.oldestRetainedSeq)
                  )
                    ? `Delivery history contains gaps. The latest continuous section resumes at seq #${stream.historyTruncatedBeforeSeq ?? match.oldestRetainedSeq}.`
                    : `Earlier deliveries before seq #${stream.historyTruncatedBeforeSeq ?? match.oldestRetainedSeq} are no longer retained on the server.`}
                </p>
              ) : null}

              {newestFirstBalls.length === 0 ? (
                <p className="font-body text-body-md text-on-surface-variant py-4">
                  {connectionStatus === 'connecting' ||
                  connectionStatus === 'replaying' ||
                  stream.historyStatus === 'recovering'
                    ? 'Syncing retained ball history from the server…'
                    : stream.historyStatus === 'incomplete'
                      ? `Retained ball history after seq #${stream.lastBallSeq} could not be recovered yet. Retry history recovery or wait for new deliveries.`
                      : stream.historyStatus === 'truncated' ||
                          (match.seq > 0 && match.oldestRetainedSeq > match.seq)
                        ? 'Earlier ball history is no longer retained on the server. New balls will stream here automatically.'
                        : 'No retained deliveries in the current cycle yet. New balls will stream here automatically.'}
                </p>
              ) : (
                <ol className="flex flex-col divide-y divide-outline-variant/30">
                  {newestFirstBalls.map((ball) => {
                    const chip = getBallChipInfo(ball);
                    const totalRuns = getDeliveryRuns(ball);
                    return (
                      <li key={ball.seq} className="py-3.5 flex items-start gap-3 md:gap-4">
                        <div className="flex flex-col items-end shrink-0 w-12 pt-0.5">
                          <span className="font-mono text-mono-md text-on-surface-variant tabular-nums">
                            {ball.over}.{ball.ballInOver}
                          </span>
                          <span className="font-mono text-mono-sm text-outline tabular-nums">
                            #{ball.seq}
                          </span>
                        </div>
                        <BallChip
                          size="sm"
                          label={chip.label}
                          variant={chip.variant}
                          ariaLabel={chip.ariaLabel}
                        />
                        <div className="flex flex-col gap-1 min-w-0">
                          <p className="font-body text-body-md text-on-surface text-pretty">
                            {ball.commentary ?? formatFactualDelivery(ball)}
                          </p>
                          <span className="font-mono text-mono-sm text-on-surface-variant tabular-nums">
                            INN {ball.innings} · {totalRuns} run{totalRuns === 1 ? '' : 's'}
                            {ball.extraType !== 'none' ? ` (${ball.extraType})` : ''}
                            {ball.wicket ? ' · WICKET' : ''}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </Card>
          </div>

          {/* Right: Real Match Snapshot & Connection Telemetry */}
          <div className="lg:col-span-4 flex flex-col gap-4">
            <Card variant="elevated" className="flex flex-col gap-4">
              <header className="flex items-center justify-between gap-2">
                <h3 className="font-title text-title-lg text-on-surface">Cycle Summary</h3>
                <span className="font-mono text-mono-sm text-primary tabular-nums">
                  CYCLE {match.cycle}
                </span>
              </header>
              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="p-3 rounded bg-surface-container-low border border-outline-variant/30 flex flex-col gap-1">
                  <span className="font-mono text-mono-lg text-secondary tabular-nums">
                    {cycleSummary.fours}
                  </span>
                  <span className="font-label text-label-sm text-on-surface-variant">Fours</span>
                </div>
                <div className="p-3 rounded bg-surface-container-low border border-outline-variant/30 flex flex-col gap-1">
                  <span className="font-mono text-mono-lg text-primary tabular-nums">
                    {cycleSummary.sixes}
                  </span>
                  <span className="font-label text-label-sm text-on-surface-variant">Sixes</span>
                </div>
                <div className="p-3 rounded bg-surface-container-low border border-outline-variant/30 flex flex-col gap-1">
                  <span className="font-mono text-mono-lg text-error tabular-nums">
                    {cycleSummary.wickets}
                  </span>
                  <span className="font-label text-label-sm text-on-surface-variant">Wickets</span>
                </div>
              </div>
              <p className="font-body text-label-sm text-on-surface-variant">
                {stream.historyStatus === 'incomplete' || stream.historyStatus === 'recovering'
                  ? `Computed from currently loaded deliveries only (${cycleSummary.count} received; history incomplete).`
                  : `Computed strictly from retained deliveries in the current cycle (${cycleSummary.count} received).`}
              </p>
            </Card>

            <Card variant="elevated" className="flex flex-col gap-3">
              <header className="flex items-center justify-between gap-2">
                <h3 className="font-title text-title-lg text-on-surface">Feed Telemetry</h3>
                <span className="font-mono text-mono-sm text-on-surface-variant uppercase">
                  {connectionStatus}
                </span>
              </header>
              <dl className="flex flex-col gap-2 font-mono text-mono-sm tabular-nums">
                <div className="flex items-center justify-between">
                  <dt className="text-on-surface-variant">Latest match seq</dt>
                  <dd className="text-on-surface">{match.seq}</dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-on-surface-variant">Last received ball seq</dt>
                  <dd className="text-primary">{stream.lastBallSeq}</dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-on-surface-variant">Oldest retained seq</dt>
                  <dd className="text-on-surface">{match.oldestRetainedSeq}</dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-on-surface-variant">History resyncs</dt>
                  <dd className={stream.hasResynced ? 'text-tertiary' : 'text-on-surface'}>
                    {stream.resyncCount}
                  </dd>
                </div>
              </dl>
            </Card>
          </div>
        </div>
      ) : (
        /* Scorecard Tab Panel */
        <div
          role="tabpanel"
          id="match-centre-panel-scorecard"
          aria-labelledby="match-centre-tab-scorecard"
          tabIndex={0}
          className="flex flex-col gap-5 focus:outline-none"
        >
          <section className="bg-surface-container rounded-lg border border-outline-variant/40 overflow-hidden">
            <div className="px-5 py-4 border-b border-outline-variant/40 flex items-center justify-between gap-2">
              <h2 className="font-title text-title-lg text-on-surface">
                Batting — {match.battingTeam}
              </h2>
              <span className="font-mono text-mono-sm text-primary tabular-nums">
                {activeScore.runs}/{activeScore.wickets} ({activeScore.oversDisplay})
              </span>
            </div>

            {match.batterStats.length === 0 ? (
              <p className="p-5 font-body text-body-md text-on-surface-variant">
                No batting stats recorded yet for the current innings.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <caption className="visually-hidden">
                    Current batting statistics for {match.battingTeam}
                  </caption>
                  <thead>
                    <tr className="border-b border-outline-variant/40 bg-surface-container-low font-label text-label-sm text-on-surface-variant">
                      <th scope="col" className="py-3 px-5">
                        Batter
                      </th>
                      <th scope="col" className="py-3 px-4 text-right">
                        R
                      </th>
                      <th scope="col" className="py-3 px-4 text-right">
                        B
                      </th>
                      <th scope="col" className="py-3 px-4 text-right">
                        4s
                      </th>
                      <th scope="col" className="py-3 px-4 text-right">
                        6s
                      </th>
                      <th scope="col" className="py-3 px-5 text-right">
                        SR
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/30 font-body text-body-md">
                    {match.batterStats.map((batter) => {
                      const isStriker = batter.name === match.striker && !batter.out;
                      const isAtCrease =
                        (batter.name === match.striker || batter.name === match.nonStriker) &&
                        !batter.out;
                      return (
                        <tr
                          key={batter.name}
                          className={isStriker ? 'bg-primary/10' : 'hover:bg-surface-container-high/50'}
                        >
                          <th scope="row" className="py-3 px-5 font-title text-title-md text-on-surface font-semibold">
                            <span>{batter.name}</span>
                            {isStriker ? (
                              <span className="ml-1.5 text-primary">*</span>
                            ) : isAtCrease ? (
                              <span className="ml-2 font-mono text-mono-sm text-on-surface-variant">
                                not out
                              </span>
                            ) : batter.out ? (
                              <span className="ml-2 font-mono text-mono-sm text-error">out</span>
                            ) : null}
                          </th>
                          <td className="py-3 px-4 text-right font-mono text-mono-md text-on-surface tabular-nums">
                            {batter.runs}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-mono-sm text-on-surface-variant tabular-nums">
                            {batter.balls}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-mono-sm text-secondary tabular-nums">
                            {batter.fours}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-mono-sm text-primary tabular-nums">
                            {batter.sixes}
                          </td>
                          <td className="py-3 px-5 text-right font-mono text-mono-sm text-on-surface-variant tabular-nums">
                            {formatStrikeRate(batter.runs, batter.balls)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="bg-surface-container rounded-lg border border-outline-variant/40 overflow-hidden">
            <div className="px-5 py-4 border-b border-outline-variant/40">
              <h2 className="font-title text-title-lg text-on-surface">
                Bowling — {match.bowlingTeam}
              </h2>
            </div>

            {match.bowlerStats.length === 0 ? (
              <p className="p-5 font-body text-body-md text-on-surface-variant">
                No bowling figures recorded yet for the current innings.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <caption className="visually-hidden">
                    Current bowling figures for {match.bowlingTeam}
                  </caption>
                  <thead>
                    <tr className="border-b border-outline-variant/40 bg-surface-container-low font-label text-label-sm text-on-surface-variant">
                      <th scope="col" className="py-3 px-5">
                        Bowler
                      </th>
                      <th scope="col" className="py-3 px-4 text-right">
                        O
                      </th>
                      <th scope="col" className="py-3 px-4 text-right">
                        R
                      </th>
                      <th scope="col" className="py-3 px-4 text-right">
                        W
                      </th>
                      <th scope="col" className="py-3 px-5 text-right">
                        Econ
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/30 font-body text-body-md">
                    {match.bowlerStats.map((bowler) => {
                      const isCurrent = bowler.name === match.bowler;
                      return (
                        <tr
                          key={bowler.name}
                          className={isCurrent ? 'bg-secondary/10' : 'hover:bg-surface-container-high/50'}
                        >
                          <th scope="row" className="py-3 px-5 font-title text-title-md text-on-surface font-semibold">
                            <span>{bowler.name}</span>
                            {isCurrent ? (
                              <span className="ml-2 font-mono text-mono-sm text-secondary">
                                bowling
                              </span>
                            ) : null}
                          </th>
                          <td className="py-3 px-4 text-right font-mono text-mono-sm text-on-surface-variant tabular-nums">
                            {formatOversFromLegalBalls(bowler.legalBalls)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-mono-sm text-on-surface tabular-nums">
                            {bowler.runsConceded}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-mono-md text-primary tabular-nums">
                            {bowler.wickets}
                          </td>
                          <td className="py-3 px-5 text-right font-mono text-mono-sm text-on-surface-variant tabular-nums">
                            {formatEconomy(bowler.runsConceded, bowler.legalBalls)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
