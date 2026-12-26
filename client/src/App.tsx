import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuthModal } from './components/auth/AuthModal';
import { AppShell, type NavRouteId } from './components/layout/AppShell';
import { AuthProvider, useAuth } from './context/AuthContext';
import { useMatchSocket } from './hooks/useMatchSocket';
import { ApiError, fetchMatches } from './lib/api';
import { getTeamCode } from './lib/cricket';
import {
  compareMatchSnapshots,
  createInitialMatchStreamState,
  isIntentionalResetSnapshot,
  mergeCachedMatchSnapshot,
  type ApplyMatchSnapshotOptions,
  type MatchStreamState,
} from './lib/matchStream';
import { DashboardPage } from './pages/DashboardPage';
import { LeaderboardPage } from './pages/LeaderboardPage';
import { LiveMatchCentrePage } from './pages/LiveMatchCentrePage';
import { MilestonePendingPage } from './pages/MilestonePendingPage';
import { PredictionsPage } from './pages/PredictionsPage';
import type { SerializedMatch } from './types/api';

interface ParsedRoute {
  navId: NavRouteId;
  matchId?: string;
}

export function parseRoute(pathname: string): ParsedRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/') return { navId: 'dashboard' };
  if (clean.startsWith('/matches/')) {
    const rawId = clean.slice('/matches/'.length).split('/')[0];
    if (rawId) {
      try {
        const decodedId = decodeURIComponent(rawId);
        if (decodedId) {
          return { navId: 'match', matchId: decodedId };
        }
      } catch {
        return { navId: 'dashboard' };
      }
    }
  }
  if (clean === '/predictions') return { navId: 'predictions' };
  if (clean === '/leaderboard') return { navId: 'leaderboard' };
  if (clean === '/chat') return { navId: 'chat' };
  return { navId: 'dashboard' };
}

function getPageTitle(route: ParsedRoute, match: SerializedMatch | null): string {
  switch (route.navId) {
    case 'match':
      return match
        ? `${getTeamCode(match.teamA)} vs ${getTeamCode(match.teamB)} | KRiKBUZZ LIVE`
        : 'Live Match Centre | KRiKBUZZ LIVE';
    case 'predictions':
      return 'Predictions | KRiKBUZZ LIVE';
    case 'leaderboard':
      return 'Leaderboard | KRiKBUZZ LIVE';
    case 'chat':
      return 'Fan Chat & AI | KRiKBUZZ LIVE';
    default:
      return 'Dashboard | KRiKBUZZ LIVE';
  }
}

function AppContent() {
  const { user, token, authLoading, openAuthModal, logout } = useAuth();
  const [pathname, setPathname] = useState<string>(() => window.location.pathname);
  const [matches, setMatches] = useState<SerializedMatch[]>([]);
  const [matchesLoading, setMatchesLoading] = useState(true);
  const [matchesError, setMatchesError] = useState<string | null>(null);

  const route = parseRoute(pathname);
  const activeMatchIdRef = useRef<string | null>(null);
  const resetGenerationsRef = useRef<Map<string, number>>(new Map());
  const getStreamStateRef = useRef<() => MatchStreamState>(() =>
    createInitialMatchStreamState(null)
  );
  const applyExternalSnapshotRef = useRef<
    (match: SerializedMatch, options?: ApplyMatchSnapshotOptions) => void
  >(() => {});

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const loadMatches = useCallback(async (signal?: AbortSignal) => {
    const startMatchId = activeMatchIdRef.current;
    const startRollbackEpoch = getStreamStateRef.current().rollbackEpoch;
    const startResetGenerations = new Map(resetGenerationsRef.current);
    setMatchesLoading(true);
    setMatchesError(null);
    try {
      const data = await fetchMatches(signal);
      if (signal?.aborted) return;

      const currentActiveId = activeMatchIdRef.current;
      const currentStream = getStreamStateRef.current();
      const activeStreamMatch = currentStream.match;
      const activeMatchResetWhileInFlight =
        currentActiveId !== null &&
        (startMatchId === currentActiveId
          ? currentStream.rollbackEpoch !== startRollbackEpoch
          : currentStream.rollbackEpoch > 0);

      if (currentActiveId) {
        const incomingActive = data.matches.find((m) => m.id === currentActiveId);
        if (incomingActive && !activeMatchResetWhileInFlight) {
          applyExternalSnapshotRef.current(incomingActive, {
            expectedRollbackEpoch:
              startMatchId === currentActiveId
                ? startRollbackEpoch
                : currentStream.rollbackEpoch,
            keepExistingOnEqual: true,
          });
        }
      }

      setMatches((prev) => {
        const prevById = new Map(prev.map((m) => [m.id, m]));
        return data.matches.map((incoming) => {
          if (incoming.id === currentActiveId && activeStreamMatch?.id === incoming.id) {
            if (activeMatchResetWhileInFlight) {
              return activeStreamMatch;
            }
            if (isIntentionalResetSnapshot(activeStreamMatch, incoming)) {
              const prevGen = resetGenerationsRef.current.get(incoming.id) ?? 0;
              resetGenerationsRef.current.set(incoming.id, prevGen + 1);
              return incoming;
            }
            return compareMatchSnapshots(incoming, activeStreamMatch) > 0
              ? incoming
              : activeStreamMatch;
          }
          const existing = prevById.get(incoming.id) ?? null;
          const currentGen = resetGenerationsRef.current.get(incoming.id) ?? 0;
          const expectedGen = startResetGenerations.get(incoming.id) ?? 0;
          const merged = mergeCachedMatchSnapshot(existing, incoming, {
            currentResetGeneration: currentGen,
            expectedResetGeneration: expectedGen,
          });
          if (existing && merged === incoming && isIntentionalResetSnapshot(existing, incoming)) {
            resetGenerationsRef.current.set(incoming.id, currentGen + 1);
          }
          return merged;
        });
      });
    } catch (err) {
      if (signal?.aborted) return;
      setMatchesError(
        err instanceof ApiError ? err.message : 'Unable to reach the server. Please try again.'
      );
    } finally {
      if (!signal?.aborted) {
        setMatchesLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadMatches(controller.signal);
    return () => controller.abort();
  }, [loadMatches]);

  const activeMatchId = route.matchId ?? matches[0]?.id ?? null;

  const initialMatch = useMemo(() => {
    if (!activeMatchId) return null;
    return matches.find((m) => m.id === activeMatchId) ?? null;
  }, [matches, activeMatchId]);

  const {
    stream,
    connectionStatus,
    reconnectAttempt,
    lastError: connectionError,
    retryNow,
    retryHistoryRecovery,
    applyExternalSnapshot,
    getStreamState,
  } = useMatchSocket({
    matchId: activeMatchId,
    initialMatch,
  });

  activeMatchIdRef.current = activeMatchId;
  getStreamStateRef.current = getStreamState;
  applyExternalSnapshotRef.current = applyExternalSnapshot;
  if (stream.match) {
    const trackedGen = resetGenerationsRef.current.get(stream.match.id) ?? 0;
    if (stream.rollbackEpoch > trackedGen) {
      resetGenerationsRef.current.set(stream.match.id, stream.rollbackEpoch);
    }
  }

  const [syncedLiveMatch, setSyncedLiveMatch] = useState<SerializedMatch | null>(null);

  // One-way sync of every accepted live stream snapshot into the match-list cache
  // so Dashboard and future refreshes stay aligned with the stream.
  useEffect(() => {
    const live = stream.match;
    if (!live || syncedLiveMatch === live) {
      return;
    }
    setSyncedLiveMatch(live);
    setMatches((prev) => {
      const existing = prev.find((m) => m.id === live.id);
      if (!existing || existing === live) return prev;
      return prev.map((m) => (m.id === live.id ? live : m));
    });
  }, [stream.match, syncedLiveMatch]);

  // Merge live WebSocket snapshot back into match list so Dashboard stays live too
  const mergedMatches = useMemo(() => {
    if (!stream.match) return matches;
    const live = stream.match;
    if (syncedLiveMatch === live) return matches;
    if (!matches.some((m) => m.id === live.id)) return matches;
    return matches.map((m) => (m.id === live.id ? live : m));
  }, [matches, stream.match, syncedLiveMatch]);

  useEffect(() => {
    document.title = getPageTitle(route, stream.match ?? initialMatch);
  }, [route.navId, route.matchId, stream.match, initialMatch]);

  const navigate = useCallback((href: string) => {
    if (window.location.pathname !== href) {
      window.history.pushState(null, '', href);
      setPathname(href);
    }
  }, []);

  const handleMatchUpdated = useCallback(
    (updated: SerializedMatch, expectedRollbackEpoch?: number) => {
      if (updated.id === activeMatchId) {
        applyExternalSnapshot(
          updated,
          expectedRollbackEpoch !== undefined ? { expectedRollbackEpoch } : undefined
        );
        return;
      }
      setMatches((prev) =>
        prev.map((m) => (m.id === updated.id ? mergeCachedMatchSnapshot(m, updated) : m))
      );
    },
    [activeMatchId, applyExternalSnapshot]
  );

  const liveCount =
    matchesLoading || matchesError
      ? null
      : mergedMatches.filter((m) => m.status === 'live').length;

  const mobileHeaderTitle =
    route.navId === 'match' && stream.match
      ? `${getTeamCode(stream.match.teamA)} vs ${getTeamCode(stream.match.teamB)}`
      : route.navId === 'predictions'
        ? 'Predictions'
        : route.navId === 'leaderboard'
          ? 'Leaderboard'
          : route.navId === 'chat'
            ? 'Fan Chat & AI'
            : undefined;

  return (
    <AppShell
      activeRoute={route.navId}
      onNavigate={navigate}
      user={user}
      authLoading={authLoading}
      onSignInClick={() => openAuthModal('login')}
      onLogoutClick={logout}
      liveCount={liveCount}
      mobileHeaderTitle={mobileHeaderTitle}
    >
      {route.navId === 'dashboard' ? (
        <DashboardPage
          matches={mergedMatches}
          loading={matchesLoading}
          error={matchesError}
          onRetry={() => void loadMatches()}
          onOpenMatch={(id) => navigate(`/matches/${encodeURIComponent(id)}`)}
          liveBalls={stream.balls}
        />
      ) : null}

      {route.navId === 'match' ? (
        <LiveMatchCentrePage
          matchId={activeMatchId ?? 'demo'}
          stream={stream}
          connectionStatus={connectionStatus}
          reconnectAttempt={reconnectAttempt}
          connectionError={connectionError}
          onRetryConnection={retryNow}
          onRetryHistory={retryHistoryRecovery}
          matchesLoading={matchesLoading}
          matchesError={matchesError}
          onRetryMatches={() => void loadMatches()}
          user={user}
          token={token}
          onMatchUpdated={handleMatchUpdated}
          onAuthoritativeSnapshot={handleMatchUpdated}
        />
      ) : null}

      {route.navId === 'predictions' ? (
        <PredictionsPage
          matchId={activeMatchId ?? 'demo'}
          stream={stream}
          connectionStatus={connectionStatus}
          matchesLoading={matchesLoading}
          matchesError={matchesError}
          onRetryMatches={() => void loadMatches()}
          user={user}
          token={token}
          onSignInClick={() => openAuthModal('login')}
          onGoToMatch={() => navigate(`/matches/${encodeURIComponent(activeMatchId ?? 'demo')}`)}
          onGoToLeaderboard={() => navigate('/leaderboard')}
        />
      ) : null}

      {route.navId === 'leaderboard' ? (
        <LeaderboardPage
          matchId={activeMatchId ?? 'demo'}
          stream={stream}
          connectionStatus={connectionStatus}
          matchesLoading={matchesLoading}
          matchesError={matchesError}
          onRetryMatches={() => void loadMatches()}
          user={user}
          onGoToPredictions={() => navigate('/predictions')}
          onGoToMatch={() => navigate(`/matches/${encodeURIComponent(activeMatchId ?? 'demo')}`)}
        />
      ) : null}

      {route.navId === 'chat' ? (
        <MilestonePendingPage
          icon="forum"
          title="Fan Chat & Ask the Match AI"
          milestoneLabel="Milestones 5 & 6"
          description="Moderated real-time fan chat and grounded Ask the Match AI will be connected once Milestones 5 and 6 are implemented."
          onGoToMatch={() => navigate(`/matches/${encodeURIComponent(activeMatchId ?? 'demo')}`)}
        />
      ) : null}

      <AuthModal />
    </AppShell>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}
