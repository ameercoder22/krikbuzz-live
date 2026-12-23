import { useCallback, useEffect, useMemo, useState } from 'react';
import { AuthModal } from './components/auth/AuthModal';
import { AppShell, type NavRouteId } from './components/layout/AppShell';
import { AuthProvider, useAuth } from './context/AuthContext';
import { useMatchSocket } from './hooks/useMatchSocket';
import { ApiError, fetchMatches } from './lib/api';
import { getTeamCode } from './lib/cricket';
import { DashboardPage } from './pages/DashboardPage';
import { LiveMatchCentrePage } from './pages/LiveMatchCentrePage';
import { MilestonePendingPage } from './pages/MilestonePendingPage';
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

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const loadMatches = useCallback(async (signal?: AbortSignal) => {
    setMatchesLoading(true);
    setMatchesError(null);
    try {
      const data = await fetchMatches(signal);
      setMatches(data.matches);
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
  } = useMatchSocket({
    matchId: activeMatchId,
    initialMatch,
  });

  // Merge live WebSocket snapshot back into match list so Dashboard stays live too
  const mergedMatches = useMemo(() => {
    if (!stream.match) return matches;
    const live = stream.match;
    const exists = matches.some((m) => m.id === live.id);
    if (!exists) return matches;
    return matches.map((m) => (m.id === live.id ? live : m));
  }, [matches, stream.match]);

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
    (updated: SerializedMatch) => {
      if (updated.id === activeMatchId) {
        applyExternalSnapshot(updated);
      }
      setMatches((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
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
        />
      ) : null}

      {route.navId === 'predictions' ? (
        <MilestonePendingPage
          icon="bolt"
          title="Over Predictions"
          milestoneLabel="Milestone 4"
          description="Over-by-over run bucket predictions (0–5, 6–10, 11+) will be connected once the Milestone 4 backend routes are built."
          onGoToMatch={() => navigate(`/matches/${encodeURIComponent(activeMatchId ?? 'demo')}`)}
        />
      ) : null}

      {route.navId === 'leaderboard' ? (
        <MilestonePendingPage
          icon="leaderboard"
          title="Leaderboard"
          milestoneLabel="Milestone 4"
          description="Live prediction standings will appear here once the Milestone 4 leaderboard endpoint and scoring updates are built."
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
