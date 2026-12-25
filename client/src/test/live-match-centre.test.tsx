import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LiveMatchCentrePage } from '../pages/LiveMatchCentrePage';
import {
  applyRecoveredBalls,
  applyWsMessage,
  createInitialMatchStreamState,
} from '../lib/matchStream';
import {
  PENDING_SIMULATION_STORAGE_KEY,
  getPendingSimulationKey,
  readPendingSimulations,
  subscribePendingSimulations,
  writePendingSimulation,
  clearPendingSimulation,
} from '../lib/pendingSimulation';
import type { PublicUser, SerializedMatch } from '../types/api';

const MATCH: SerializedMatch = {
  id: 'demo',
  title: 'India vs Australia — Live Demo T20',
  status: 'live',
  seq: 3,
  cycle: 1,
  innings: 1,
  over: 1,
  legalBallsInOver: 3,
  currentOverRuns: 11,
  teamA: 'India',
  teamB: 'Australia',
  battingTeam: 'India',
  bowlingTeam: 'Australia',
  innings1: { runs: 11, wickets: 0, legalBalls: 3, oversDisplay: '0.3', runRate: 22 },
  innings2: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
  striker: 'R. Sharma',
  nonStriker: 'V. Kohli',
  bowler: 'M. Starc',
  batterStats: [
    { name: 'R. Sharma', runs: 10, balls: 2, fours: 1, sixes: 1, out: false },
    { name: 'V. Kohli', runs: 1, balls: 1, fours: 0, sixes: 0, out: false },
  ],
  bowlerStats: [{ name: 'M. Starc', legalBalls: 3, runsConceded: 11, wickets: 0 }],
  target: null,
  oldestRetainedSeq: 1,
  updatedAt: '2026-12-22T08:00:00.000Z',
};

function buildPopulatedStream() {
  let state = createInitialMatchStreamState(MATCH);
  state = applyWsMessage(state, {
    type: 'ball',
    matchId: 'demo',
    seq: 1,
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    batter: 'R. Sharma',
    bowler: 'M. Starc',
    batterRuns: 4,
    extraRuns: 0,
    extraType: 'none',
    wicket: false,
    wicketKind: null,
    legal: true,
    commentary: null,
    timestamp: '2026-12-22T08:00:01.000Z',
  });
  state = applyWsMessage(state, {
    type: 'ball',
    matchId: 'demo',
    seq: 2,
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 2,
    batter: 'R. Sharma',
    bowler: 'M. Starc',
    batterRuns: 6,
    extraRuns: 0,
    extraType: 'none',
    wicket: false,
    wicketKind: null,
    legal: true,
    commentary: 'Lofted over mid-off for six.',
    timestamp: '2026-12-22T08:00:03.000Z',
  });
  state = applyWsMessage(state, {
    type: 'ball',
    matchId: 'demo',
    seq: 3,
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 3,
    batter: 'V. Kohli',
    bowler: 'M. Starc',
    batterRuns: 1,
    extraRuns: 0,
    extraType: 'none',
    wicket: false,
    wicketKind: null,
    legal: true,
    commentary: null,
    timestamp: '2026-12-22T08:00:05.000Z',
  });
  return state;
}

describe('LiveMatchCentrePage', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('renders live scoreboard, over timeline, commentary feed, and switches to scorecard tab', () => {
    const stream = buildPopulatedStream();
    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={stream}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={null}
        token={null}
        onMatchUpdated={vi.fn()}
      />
    );

    expect(screen.getByText('India vs Australia — Live Demo T20')).toBeInTheDocument();
    expect(screen.getByText('LIVE · SEQ #3')).toBeInTheDocument();
    expect(screen.getByText('11/0')).toBeInTheDocument();
    expect(screen.getByText('0.3 ov')).toBeInTheDocument();
    expect(screen.getByText('Lofted over mid-off for six.')).toBeInTheDocument();
    expect(screen.getByText('M. Starc to R. Sharma, FOUR.')).toBeInTheDocument();

    // No fabricated Stitch placeholders
    expect(screen.queryByText(/Win Probability/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/142ms SYNC/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Simulate Next Ball/i })).not.toBeInTheDocument();

    // Switch to Scorecard tab
    fireEvent.click(screen.getByRole('tab', { name: 'Scorecard' }));
    expect(screen.getByRole('table', { name: /Current batting statistics/i })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: /Current bowling figures/i })).toBeInTheDocument();
  });

  it('shows Simulate Next Ball only for admin users and triggers POST /api/matches/:id/simulate', async () => {
    const fanUser: PublicUser = {
      id: 'u1',
      email: 'fan@example.com',
      name: 'Fan User',
      role: 'fan',
      tokenVersion: 0,
    };
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };

    const { rerender } = render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={fanUser}
        token="fan-token"
        onMatchUpdated={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: /Simulate Next Ball/i })).not.toBeInTheDocument();

    const onMatchUpdated = vi.fn();
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ball: { ...buildPopulatedStream().balls[0], seq: 4, ballInOver: 4 },
          match: { ...MATCH, seq: 4, legalBallsInOver: 4 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    rerender(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Simulate Next Ball/i }));

    await waitFor(() => {
      expect(onMatchUpdated).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText(/Delivered seq #4/i)).toBeInTheDocument();
  });

  it('shows reconnecting banner and manual reconnect button when socket drops', () => {
    const onRetryConnection = vi.fn();
    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="reconnecting"
        reconnectAttempt={2}
        connectionError="Network dropped."
        onRetryConnection={onRetryConnection}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={null}
        token={null}
        onMatchUpdated={vi.fn()}
      />
    );

    expect(screen.getByText(/RECONNECTING/)).toBeInTheDocument();
    expect(screen.getByText(/Reconnecting from seq #3 \(attempt 2\)/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Reconnect Now/i }));
    expect(onRetryConnection).toHaveBeenCalledTimes(1);
  });

  it('displays authoritative oversDisplay in the centre chase panel (2nd innings 2.3, not 3.3)', () => {
    const chaseMatch: SerializedMatch = {
      ...MATCH,
      seq: 2133,
      cycle: 35,
      innings: 2,
      over: 3,
      legalBallsInOver: 3,
      currentOverRuns: 9,
      battingTeam: 'Australia',
      bowlingTeam: 'India',
      innings1: { runs: 59, wickets: 2, legalBalls: 30, oversDisplay: '5.0', runRate: 11.8 },
      innings2: { runs: 38, wickets: 1, legalBalls: 15, oversDisplay: '2.3', runRate: 15.2 },
      target: 60,
    };

    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={createInitialMatchStreamState(chaseMatch)}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={null}
        token={null}
        onMatchUpdated={vi.fn()}
      />
    );

    const scoreboard = within(screen.getByRole('region', { name: 'Live Scoreboard' }));
    expect(scoreboard.getByText('2.3 ov')).toBeInTheDocument();
    expect(
      scoreboard.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent?.trim() === 'OV 2.3')
    ).toBeInTheDocument();
    expect(scoreboard.queryByText('3.3')).not.toBeInTheDocument();
    expect(scoreboard.getByText('15.20')).toBeInTheDocument();
    expect(scoreboard.getByText('Australia need 22 runs')).toBeInTheDocument();
  });

  it('displays OV 0.0 at start of innings and OV 2.0 on a completed over boundary', () => {
    const startMatch: SerializedMatch = {
      ...MATCH,
      seq: 0,
      innings: 1,
      over: 1,
      legalBallsInOver: 0,
      currentOverRuns: 0,
      innings1: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
    };

    const { rerender } = render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={createInitialMatchStreamState(startMatch)}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={null}
        token={null}
        onMatchUpdated={vi.fn()}
      />
    );

    const startScoreboard = within(screen.getByRole('region', { name: 'Live Scoreboard' }));
    expect(startScoreboard.getByText('0.0 ov')).toBeInTheDocument();
    expect(
      startScoreboard.getByText(
        (_, el) => el?.tagName === 'SPAN' && el.textContent?.trim() === 'OV 0.0'
      )
    ).toBeInTheDocument();
    expect(startScoreboard.queryByText('1.0')).not.toBeInTheDocument();

    const completedOverMatch: SerializedMatch = {
      ...MATCH,
      seq: 12,
      innings: 1,
      over: 3,
      legalBallsInOver: 0,
      currentOverRuns: 0,
      innings1: { runs: 24, wickets: 1, legalBalls: 12, oversDisplay: '2.0', runRate: 12 },
    };

    rerender(
      <LiveMatchCentrePage
        matchId="demo"
        stream={createInitialMatchStreamState(completedOverMatch)}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={null}
        token={null}
        onMatchUpdated={vi.fn()}
      />
    );

    const completedScoreboard = within(screen.getByRole('region', { name: 'Live Scoreboard' }));
    expect(completedScoreboard.getByText('2.0 ov')).toBeInTheDocument();
    expect(
      completedScoreboard.getByText(
        (_, el) => el?.tagName === 'SPAN' && el.textContent?.trim() === 'OV 2.0'
      )
    ).toBeInTheDocument();
    expect(completedScoreboard.queryByText('3.0')).not.toBeInTheDocument();
  });

  it('ignores delayed simulate response after navigating to another match', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const matchA: SerializedMatch = { ...MATCH, id: 'match-a', title: 'Match Alpha' };
    const matchB: SerializedMatch = { ...MATCH, id: 'match-b', title: 'Match Beta' };

    let resolveSim!: (res: Response) => void;
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveSim = resolve;
        })
    );

    const onMatchUpdated = vi.fn();
    const { rerender } = render(
      <LiveMatchCentrePage
        matchId="match-a"
        stream={createInitialMatchStreamState(matchA)}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Simulate Next Ball/i }));

    // Navigate to match-b BEFORE match-a's simulate request resolves
    rerender(
      <LiveMatchCentrePage
        matchId="match-b"
        stream={createInitialMatchStreamState(matchB)}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    resolveSim(
      new Response(
        JSON.stringify({
          ball: { ...buildPopulatedStream().balls[0], matchId: 'match-a', seq: 99, ballInOver: 1 },
          match: { ...matchA, seq: 99 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    await waitFor(() => {
      expect(screen.getByText('Match Beta')).toBeInTheDocument();
    });
    expect(onMatchUpdated).not.toHaveBeenCalled();
    expect(screen.queryByText(/Delivered seq #99/i)).not.toBeInTheDocument();
  });

  it('gives ball chips and pending slots visually-hidden accessible text without aria-label on roleless spans', () => {
    const stream = buildPopulatedStream();
    const { container } = render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={stream}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={null}
        token={null}
        onMatchUpdated={vi.fn()}
      />
    );

    expect(screen.getAllByText('Over 1.1: Four').length).toBeGreaterThan(0);
    expect(screen.getByText('Pending legal ball 4')).toBeInTheDocument();
    expect(container.querySelectorAll('span[aria-label]:not([role])')).toHaveLength(0);
  });

  it('shows honest unavailable-history message when retained balls are truncated and empty', () => {
    const truncatedMatch: SerializedMatch = { ...MATCH, seq: 10, oldestRetainedSeq: 11 };
    let stream = createInitialMatchStreamState(truncatedMatch);
    stream = applyWsMessage(stream, {
      type: 'resync',
      matchId: 'demo',
      seq: 10,
      match: truncatedMatch,
    });

    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={stream}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={null}
        token={null}
        onMatchUpdated={vi.fn()}
      />
    );

    expect(
      screen.getByText(/Earlier ball history is no longer retained on the server/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/No retained deliveries in the current cycle yet/i)
    ).not.toBeInTheDocument();
  });

  it('shows incomplete history alert and invokes onRetryHistory when Retry History is clicked', () => {
    const onRetryHistory = vi.fn();
    let stream = createInitialMatchStreamState(MATCH);
    stream = applyWsMessage(stream, {
      type: 'resync',
      matchId: 'demo',
      seq: 3,
      match: MATCH,
    });

    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={stream}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        onRetryHistory={onRetryHistory}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={null}
        token={null}
        onMatchUpdated={vi.fn()}
      />
    );

    expect(screen.getByText(/Ball history after seq #0 is incomplete/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry History/i }));
    expect(onRetryHistory).toHaveBeenCalledTimes(1);
  });

  it('treats network failure on simulate as ambiguous, reconciles via GET /api/matches without retrying POST, and disables re-submit', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const advancedMatch: SerializedMatch = { ...MATCH, seq: 4, legalBallsInOver: 4 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/simulate') && init?.method === 'POST') {
        throw new TypeError('Failed to fetch');
      }
      if (url === '/api/matches') {
        return new Response(JSON.stringify({ matches: [advancedMatch] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });
    globalThis.fetch = fetchMock;

    const onMatchUpdated = vi.fn();
    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Simulate Next Ball/i }));

    await waitFor(() => {
      expect(onMatchUpdated).toHaveBeenCalledWith(advancedMatch);
    });

    const postCalls = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
    const getCalls = fetchMock.mock.calls.filter(
      ([url, init]) => String(url) === '/api/matches' && (!init?.method || init.method === 'GET')
    );
    expect(postCalls).toHaveLength(1);
    expect(getCalls).toHaveLength(1);

    expect(
      screen.getByText(/Simulation response was lost.*advanced from seq #3 to seq #4/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Allow Next Simulation/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Refresh Match State/i }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(
          ([url, init]) => String(url) === '/api/matches' && (!init?.method || init.method === 'GET')
        )
      ).toHaveLength(2);
    });
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeDisabled();
  });

  it('treats 500 error on simulate as ambiguous, keeps Simulate Next Ball disabled after Refresh Match State', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/simulate') && init?.method === 'POST') {
        return new Response(JSON.stringify({ error: 'Internal server error' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/matches') {
        return new Response(JSON.stringify({ matches: [MATCH] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });
    globalThis.fetch = fetchMock;

    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Simulate Next Ball/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/original request may still commit.*currently seq #3.*does not prove the request failed/i)
      ).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Allow Next Simulation/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Refresh Match State/i }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(([url]) => String(url) === '/api/matches')
      ).toHaveLength(2);
    });
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    expect(
      screen.getByText(/original request may still commit.*currently seq #3.*does not prove the request failed/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeDisabled();
  });

  it('treats definite 403 rejection as unsuccessful without reconciling and allows another simulation attempt', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const nextMatch: SerializedMatch = { ...MATCH, seq: 4, legalBallsInOver: 4 };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Admin role required' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ball: { ...buildPopulatedStream().balls[0], seq: 4, ballInOver: 4 },
            match: nextMatch,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
    globalThis.fetch = fetchMock;

    const onMatchUpdated = vi.fn();
    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Simulate Next Ball/i }));

    await waitFor(() => {
      expect(screen.getByText(/Admin role required/i)).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readPendingSimulations('demo')).toEqual([]);
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: /Simulate Next Ball/i }));
    await waitFor(() => {
      expect(onMatchUpdated).toHaveBeenCalledWith(nextMatch);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Delivered seq #4/i)).toBeInTheDocument();
  });

  it('treats initial POST 409 lease conflict as unconfirmed, keeps pending request persisted, and clears only after status reconciliation confirms commit', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const committedMatch: SerializedMatch = { ...MATCH, seq: 4, legalBallsInOver: 4 };
    let submittedRequestId = '';
    let statusCalls = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/matches/demo/simulate' && init?.method === 'POST') {
        const headers = new Headers(init.headers);
        submittedRequestId = headers.get('idempotency-key') ?? '';
        return new Response(
          JSON.stringify({ error: 'This instance does not hold the active simulator lease' }),
          { status: 409, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === `/api/matches/demo/simulate/${encodeURIComponent(submittedRequestId)}`) {
        statusCalls += 1;
        if (statusCalls === 1) {
          return new Response(
            JSON.stringify({
              status: 'not_found',
              requestId: submittedRequestId,
              match: MATCH,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            status: 'committed',
            requestId: submittedRequestId,
            ball: { ...buildPopulatedStream().balls[0], seq: 4, ballInOver: 4 },
            match: committedMatch,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const onMatchUpdated = vi.fn();
    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Simulate Next Ball/i }));

    await waitFor(() => {
      expect(screen.getByText(/is not confirmed on the server/i)).toBeInTheDocument();
    });
    expect(submittedRequestId).toBeTruthy();
    expect(readPendingSimulations('demo').map((r) => r.requestId)).toEqual([submittedRequestId]);
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Retry Pending Request/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Refresh Match State/i })).toBeInTheDocument();

    // Subsequent status reconciliation confirms commit and clears the persisted request
    fireEvent.click(screen.getByRole('button', { name: /Refresh Match State/i }));

    await waitFor(() => {
      expect(screen.getByText(/Confirmed delivery seq #4/i)).toBeInTheDocument();
    });
    expect(onMatchUpdated).toHaveBeenCalledWith(committedMatch);
    expect(readPendingSimulations('demo')).toEqual([]);
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();
  });

  it('handles retry POST 409 consistently with initial POST by preserving pending request and reconciling status', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const committedMatch: SerializedMatch = { ...MATCH, seq: 4, legalBallsInOver: 4 };
    writePendingSimulation({
      matchId: 'demo',
      requestId: 'retry-409-req',
      preSubmitSeq: 3,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:00.000Z',
    });

    let statusCalls = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/matches/demo/simulate' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ error: 'This instance does not hold the active simulator lease' }),
          { status: 409, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === '/api/matches/demo/simulate/retry-409-req') {
        statusCalls += 1;
        if (statusCalls === 1) {
          return new Response(
            JSON.stringify({ status: 'not_found', requestId: 'retry-409-req', match: MATCH }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (statusCalls === 2) {
          return new Response(
            JSON.stringify({ status: 'pending', requestId: 'retry-409-req', match: MATCH }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            status: 'committed',
            requestId: 'retry-409-req',
            ball: { ...buildPopulatedStream().balls[0], seq: 4, ballInOver: 4 },
            match: committedMatch,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const onMatchUpdated = vi.fn();
    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/is not confirmed on the server/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Retry Pending Request/i }));

    await waitFor(() => {
      expect(screen.getByText(/is still processing on the server/i)).toBeInTheDocument();
    });
    expect(statusCalls).toBe(2);
    expect(readPendingSimulations('demo').map((r) => r.requestId)).toEqual(['retry-409-req']);
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /Refresh Match State/i }));

    await waitFor(() => {
      expect(screen.getByText(/Confirmed delivery seq #4/i)).toBeInTheDocument();
    });
    expect(onMatchUpdated).toHaveBeenCalledWith(committedMatch);
    expect(readPendingSimulations('demo')).toEqual([]);
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();
  });

  it('renders available deliveries and an accurate partial-history notice for an internal truncated gap', () => {
    const match15: SerializedMatch = { ...MATCH, seq: 15, oldestRetainedSeq: 11 };
    const sampleBall = buildPopulatedStream().balls[0];
    let stream = createInitialMatchStreamState(match15);
    stream = applyWsMessage(stream, {
      type: 'resync',
      matchId: 'demo',
      seq: 15,
      match: match15,
    });
    stream = applyRecoveredBalls(stream, {
      balls: [
        { ...sampleBall, seq: 11, over: 2, ballInOver: 5, commentary: 'Ball eleven' },
        { ...sampleBall, seq: 12, over: 2, ballInOver: 6, commentary: 'Ball twelve' },
        { ...sampleBall, seq: 14, over: 3, ballInOver: 2, commentary: 'Ball fourteen' },
        { ...sampleBall, seq: 15, over: 3, ballInOver: 3, commentary: 'Ball fifteen' },
      ],
      truncated: true,
      oldestRetainedSeq: 11,
      recoveryFromSeq: 14,
    });

    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={stream}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        onRetryHistory={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={null}
        token={null}
        onMatchUpdated={vi.fn()}
      />
    );

    expect(screen.getByText('Ball eleven')).toBeInTheDocument();
    expect(screen.getByText('Ball twelve')).toBeInTheDocument();
    expect(screen.getByText('Ball fourteen')).toBeInTheDocument();
    expect(screen.getByText('Ball fifteen')).toBeInTheDocument();
    expect(
      screen.getByText('Delivery history contains gaps. The latest continuous section resumes at seq #14.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retry History/i })).not.toBeInTheDocument();
  });

  it('persists pending simulation requestId across reload, does not clear on match advance, and retries idempotently', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const advancedMatch: SerializedMatch = { ...MATCH, seq: 4, legalBallsInOver: 4 };
    const deliveredMatch: SerializedMatch = { ...MATCH, seq: 5, legalBallsInOver: 5 };
    const sentRequestIds: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/matches/demo/simulate' && init?.method === 'POST') {
        const headers = new Headers(init.headers);
        const body = init.body ? (JSON.parse(String(init.body)) as { requestId?: string }) : {};
        const reqId = headers.get('idempotency-key') ?? body.requestId ?? '';
        sentRequestIds.push(reqId);
        if (sentRequestIds.length === 1) {
          throw new TypeError('Network lost');
        }
        return new Response(
          JSON.stringify({
            ball: { ...buildPopulatedStream().balls[0], seq: 5, ballInOver: 5 },
            match: deliveredMatch,
            requestId: reqId,
            replayed: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/matches/demo/simulate/')) {
        return new Response(
          JSON.stringify({
            status: 'not_found',
            requestId: sentRequestIds[0],
            match: advancedMatch,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const onMatchUpdated = vi.fn();
    const { unmount } = render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Simulate Next Ball/i }));

    await waitFor(() => {
      expect(screen.getByText(/not confirmed on the server.*advanced from seq #3 to seq #4/i)).toBeInTheDocument();
    });
    expect(sentRequestIds).toHaveLength(1);
    expect(sentRequestIds[0]).toBeTruthy();
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeDisabled();

    // Simulate full reload (unmount + fresh mount) with advanced live match snapshot
    unmount();

    const { rerender } = render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={createInitialMatchStreamState(advancedMatch)}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/not confirmed on the server.*advanced from seq #3 to seq #4/i)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeDisabled();

    // Advancing stream.match again must NOT clear uncertainty
    rerender(
      <LiveMatchCentrePage
        matchId="demo"
        stream={createInitialMatchStreamState({ ...advancedMatch, seq: 6 })}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeDisabled();

    // Retry Pending Request reuses the exact same requestId and clears uncertainty only after 200 OK
    fireEvent.click(screen.getByRole('button', { name: /Retry Pending Request/i }));
    await waitFor(() => {
      expect(screen.getByText(/Delivered seq #5/i)).toBeInTheDocument();
    });
    expect(sentRequestIds).toHaveLength(2);
    expect(sentRequestIds[1]).toBe(sentRequestIds[0]);
    expect(window.localStorage.getItem('krikbuzz_pending_simulation_v1')).toBeNull();
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();
  });

  it('clears persisted pending simulation on reload only after authoritative committed status confirmation', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const committedMatch: SerializedMatch = { ...MATCH, seq: 4, legalBallsInOver: 4 };
    window.localStorage.setItem(
      'krikbuzz_pending_simulation_v1',
      JSON.stringify({
        demo: {
          matchId: 'demo',
          requestId: 'persisted-req-99',
          preSubmitSeq: 3,
          preSubmitCycle: 1,
          createdAt: '2026-12-22T08:00:00.000Z',
        },
      })
    );

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/matches/demo/simulate/persisted-req-99') {
        return new Response(
          JSON.stringify({
            status: 'committed',
            requestId: 'persisted-req-99',
            ball: { ...buildPopulatedStream().balls[0], seq: 4, ballInOver: 4 },
            match: committedMatch,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });
    globalThis.fetch = fetchMock;

    const onMatchUpdated = vi.fn();
    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/Confirmed delivery seq #4/i)).toBeInTheDocument();
    });
    expect(onMatchUpdated).toHaveBeenCalledWith(committedMatch);
    expect(window.localStorage.getItem('krikbuzz_pending_simulation_v1')).toBeNull();
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url) === '/api/matches/demo/simulate')
    ).toHaveLength(0);
  });

  it('syncs unresolved requests across tabs via storage events and clears only the confirmed requestId', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };

    // Simulate two concurrent tabs writing distinct unresolved requests for the same match
    writePendingSimulation({
      matchId: 'demo',
      requestId: 'tab-req-a',
      preSubmitSeq: 3,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:01.000Z',
    });
    writePendingSimulation({
      matchId: 'demo',
      requestId: 'tab-req-b',
      preSubmitSeq: 3,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:02.000Z',
    });

    expect(readPendingSimulations('demo').map((r) => r.requestId)).toEqual([
      'tab-req-a',
      'tab-req-b',
    ]);

    // Clearing request B must NOT delete request A
    clearPendingSimulation('demo', 'tab-req-b');
    expect(readPendingSimulations('demo').map((r) => r.requestId)).toEqual(['tab-req-a']);

    // Re-add request B so UI sees both unresolved requests
    writePendingSimulation({
      matchId: 'demo',
      requestId: 'tab-req-b',
      preSubmitSeq: 3,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:02.000Z',
    });

    // Verify independent per-request localStorage keys (no shared map overwrite)
    const keyA = getPendingSimulationKey('demo', 'tab-req-a');
    const keyB = getPendingSimulationKey('demo', 'tab-req-b');
    expect(keyA).not.toBe(keyB);
    const rawA = window.localStorage.getItem(keyA)!;
    const rawB = window.localStorage.getItem(keyB)!;
    expect(rawA).toBeTruthy();
    expect(rawB).toBeTruthy();
    expect(window.localStorage.getItem(PENDING_SIMULATION_STORAGE_KEY)).toBeNull();
    window.localStorage.clear();

    const committedMatchA: SerializedMatch = { ...MATCH, seq: 4, legalBallsInOver: 4 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/matches/demo/simulate/tab-req-a') {
        return new Response(
          JSON.stringify({
            status: 'committed',
            requestId: 'tab-req-a',
            ball: { ...buildPopulatedStream().balls[0], seq: 4, ballInOver: 4 },
            match: committedMatchA,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === '/api/matches/demo/simulate/tab-req-b') {
        return new Response(
          JSON.stringify({
            status: 'not_found',
            requestId: 'tab-req-b',
            match: committedMatchA,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });
    globalThis.fetch = fetchMock;

    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();

    // Simulate Tab A persisting both requests under independent keys and firing a storage event
    await act(async () => {
      window.localStorage.setItem(keyA, rawA);
      window.localStorage.setItem(keyB, rawB);
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: keyA,
          newValue: rawA,
        })
      );
    });

    // Tab B disables Simulate Next Ball, confirms tab-req-a, and keeps tab-req-b unresolved
    await waitFor(() => {
      expect(readPendingSimulations('demo').map((r) => r.requestId)).toEqual(['tab-req-b']);
    });
    await waitFor(() => {
      expect(screen.getByText(/tab-req-.*is not confirmed on the server/i)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeDisabled();
  });

  it('refuses to send POST /simulate when localStorage.setItem fails', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;

    try {
      expect(
        writePendingSimulation({
          matchId: 'demo',
          requestId: 'req-fail',
          preSubmitSeq: 3,
          preSubmitCycle: 1,
          createdAt: '2026-12-22T08:00:00.000Z',
        })
      ).toBe(false);

      render(
        <LiveMatchCentrePage
          matchId="demo"
          stream={buildPopulatedStream()}
          connectionStatus="live"
          reconnectAttempt={0}
          connectionError={null}
          onRetryConnection={vi.fn()}
          matchesLoading={false}
          matchesError={null}
          onRetryMatches={vi.fn()}
          user={adminUser}
          token="admin-token"
          onMatchUpdated={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Simulate Next Ball/i }));

      await waitFor(() => {
        expect(
          screen.getByText(/Could not persist the simulation request locally.*not submitted/i)
        ).toBeInTheDocument();
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it('supports interleaved concurrent adds and clears without overwriting or resurrecting deleted requests', () => {
    const recA = {
      matchId: 'demo',
      requestId: 'conc-a',
      preSubmitSeq: 1,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:01.000Z',
    };
    const recB = {
      matchId: 'demo',
      requestId: 'conc-b',
      preSubmitSeq: 1,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:02.000Z',
    };
    const recC = {
      matchId: 'demo',
      requestId: 'conc-c',
      preSubmitSeq: 1,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:03.000Z',
    };

    expect(writePendingSimulation(recA)).toBe(true);
    expect(writePendingSimulation(recB)).toBe(true);
    clearPendingSimulation('demo', 'conc-a');
    expect(writePendingSimulation(recC)).toBe(true);
    clearPendingSimulation('demo', 'conc-b');

    expect(readPendingSimulations('demo').map((r) => r.requestId)).toEqual(['conc-c']);
    expect(window.localStorage.getItem(getPendingSimulationKey('demo', 'conc-a'))).toBeNull();
    expect(window.localStorage.getItem(getPendingSimulationKey('demo', 'conc-b'))).toBeNull();
    expect(window.localStorage.getItem(getPendingSimulationKey('demo', 'conc-c'))).not.toBeNull();

    // Legacy v1 entry still hydrates alongside v2 and clears cleanly without touching v2
    window.localStorage.setItem(
      PENDING_SIMULATION_STORAGE_KEY,
      JSON.stringify({
        demo: {
          matchId: 'demo',
          requestId: 'legacy-1',
          preSubmitSeq: 1,
          preSubmitCycle: 1,
          createdAt: '2026-12-22T07:59:00.000Z',
        },
      })
    );
    expect(readPendingSimulations('demo').map((r) => r.requestId)).toEqual([
      'legacy-1',
      'conc-c',
    ]);
    clearPendingSimulation('demo', 'legacy-1');
    expect(readPendingSimulations('demo').map((r) => r.requestId)).toEqual(['conc-c']);
    expect(window.localStorage.getItem(PENDING_SIMULATION_STORAGE_KEY)).toBeNull();
  });

  it('notifies same-document subscribers on write and clear without leaking listeners or breaking cross-tab storage events', () => {
    const demoSubA = vi.fn();
    const demoSubB = vi.fn();
    const otherSub = vi.fn();

    const unsubA = subscribePendingSimulations('demo', demoSubA);
    const unsubB = subscribePendingSimulations('demo', demoSubB);
    const unsubOther = subscribePendingSimulations('other-match', otherSub);

    const rec = {
      matchId: 'demo',
      requestId: 'sub-req-1',
      preSubmitSeq: 1,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:10:00.000Z',
    };

    expect(writePendingSimulation(rec)).toBe(true);
    expect(demoSubA).toHaveBeenCalledTimes(1);
    expect(demoSubB).toHaveBeenCalledTimes(1);
    expect(demoSubA).toHaveBeenLastCalledWith([rec]);
    expect(demoSubB).toHaveBeenLastCalledWith([rec]);
    expect(otherSub).not.toHaveBeenCalled();

    // Failed write must NOT notify subscribers
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    try {
      expect(
        writePendingSimulation({ ...rec, requestId: 'sub-req-fail' })
      ).toBe(false);
    } finally {
      setItemSpy.mockRestore();
    }
    expect(demoSubA).toHaveBeenCalledTimes(1);
    expect(demoSubB).toHaveBeenCalledTimes(1);

    // Clear v2 entry notifies both same-document subscribers
    clearPendingSimulation('demo', 'sub-req-1');
    expect(demoSubA).toHaveBeenCalledTimes(2);
    expect(demoSubB).toHaveBeenCalledTimes(2);
    expect(demoSubA).toHaveBeenLastCalledWith([]);
    expect(demoSubB).toHaveBeenLastCalledWith([]);
    expect(otherSub).not.toHaveBeenCalled();

    // Legacy v1 entry clear also notifies same-document subscribers
    const legacyRec = {
      matchId: 'demo',
      requestId: 'sub-legacy-1',
      preSubmitSeq: 1,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:05:00.000Z',
    };
    window.localStorage.setItem(
      PENDING_SIMULATION_STORAGE_KEY,
      JSON.stringify({ demo: legacyRec })
    );
    clearPendingSimulation('demo', 'sub-legacy-1');
    expect(demoSubA).toHaveBeenCalledTimes(3);
    expect(demoSubB).toHaveBeenCalledTimes(3);
    expect(demoSubA).toHaveBeenLastCalledWith([]);
    expect(demoSubB).toHaveBeenLastCalledWith([]);

    // Unsubscribing one subscriber (idempotently) stops notifications for it while keeping the other active
    unsubA();
    unsubA();
    expect(writePendingSimulation(rec)).toBe(true);
    expect(demoSubA).toHaveBeenCalledTimes(3);
    expect(demoSubB).toHaveBeenCalledTimes(4);
    expect(demoSubB).toHaveBeenLastCalledWith([rec]);

    // Native cross-tab StorageEvent still notifies remaining subscriber
    const key = getPendingSimulationKey('demo', 'sub-req-1');
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: JSON.stringify(rec) }));
    expect(demoSubA).toHaveBeenCalledTimes(3);
    expect(demoSubB).toHaveBeenCalledTimes(5);
    expect(demoSubB).toHaveBeenLastCalledWith([rec]);

    unsubB();
    unsubOther();
  });

  it('updates a second mounted consumer in the same document when the first clears a pending simulation request', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const deliveredMatch: SerializedMatch = { ...MATCH, seq: 4, legalBallsInOver: 4 };
    writePendingSimulation({
      matchId: 'demo',
      requestId: 'same-doc-req-1',
      preSubmitSeq: 3,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:00.000Z',
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/matches/demo/simulate/same-doc-req-1') {
        return new Response(
          JSON.stringify({
            status: 'not_found',
            requestId: 'same-doc-req-1',
            match: MATCH,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === '/api/matches/demo/simulate' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            ball: { ...buildPopulatedStream().balls[0], seq: 4, ballInOver: 4 },
            match: deliveredMatch,
            requestId: 'same-doc-req-1',
            replayed: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });

    render(
      <div>
        <div data-testid="consumer-1">
          <LiveMatchCentrePage
            matchId="demo"
            stream={buildPopulatedStream()}
            connectionStatus="live"
            reconnectAttempt={0}
            connectionError={null}
            onRetryConnection={vi.fn()}
            matchesLoading={false}
            matchesError={null}
            onRetryMatches={vi.fn()}
            user={adminUser}
            token="admin-token"
            onMatchUpdated={vi.fn()}
          />
        </div>
        <div data-testid="consumer-2">
          <LiveMatchCentrePage
            matchId="demo"
            stream={buildPopulatedStream()}
            connectionStatus="live"
            reconnectAttempt={0}
            connectionError={null}
            onRetryConnection={vi.fn()}
            matchesLoading={false}
            matchesError={null}
            onRetryMatches={vi.fn()}
            user={adminUser}
            token="admin-token"
            onMatchUpdated={vi.fn()}
          />
        </div>
      </div>
    );

    const consumer1 = within(screen.getByTestId('consumer-1'));
    const consumer2 = within(screen.getByTestId('consumer-2'));

    await waitFor(() => {
      expect(consumer1.getByText(/not confirmed on the server/i)).toBeInTheDocument();
      expect(consumer2.getByText(/not confirmed on the server/i)).toBeInTheDocument();
    });
    expect(consumer1.getByRole('button', { name: /Simulate Next Ball/i })).toBeDisabled();
    expect(consumer2.getByRole('button', { name: /Simulate Next Ball/i })).toBeDisabled();

    // Consumer 1 retries and clears the pending request; Consumer 2 must update without reload
    fireEvent.click(consumer1.getByRole('button', { name: /Retry Pending Request/i }));

    await waitFor(() => {
      expect(consumer1.getByText(/Delivered seq #4/i)).toBeInTheDocument();
      expect(consumer2.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();
    });
    expect(consumer2.queryByText(/not confirmed on the server/i)).not.toBeInTheDocument();
    expect(readPendingSimulations('demo')).toEqual([]);
  });

  function createDeferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  it('aborts active reconciliation and ignores delayed pending response when its pending request disappears', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const statusDeferred = createDeferred<Response>();
    let statusSignal: AbortSignal | undefined;
    const onMatchUpdated = vi.fn();

    writePendingSimulation({
      matchId: 'demo',
      requestId: 'stale-pending-req',
      preSubmitSeq: 3,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:00.000Z',
    });

    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/matches/demo/simulate/stale-pending-req') {
        statusSignal = init?.signal ?? undefined;
        return statusDeferred.promise;
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    expect(screen.getByRole('button', { name: /Checking Status…/i })).toBeDisabled();
    expect(statusSignal?.aborted).toBe(false);

    // Another consumer confirms and clears the request while status lookup is in flight
    act(() => {
      clearPendingSimulation('demo', 'stale-pending-req');
    });

    expect(statusSignal?.aborted).toBe(true);
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Delayed 'pending' response arrives after removal — must NOT restore stale warning
    await act(async () => {
      statusDeferred.resolve(
        new Response(
          JSON.stringify({
            status: 'pending',
            requestId: 'stale-pending-req',
            match: MATCH,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
      await Promise.resolve();
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();
    expect(onMatchUpdated).not.toHaveBeenCalled();
  });

  it('aborts active reconciliation and ignores delayed not_found response when its pending request disappears', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const statusDeferred = createDeferred<Response>();
    let statusSignal: AbortSignal | undefined;
    const onMatchUpdated = vi.fn();

    writePendingSimulation({
      matchId: 'demo',
      requestId: 'stale-notfound-req',
      preSubmitSeq: 3,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:00.000Z',
    });

    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/matches/demo/simulate/stale-notfound-req') {
        statusSignal = init?.signal ?? undefined;
        return statusDeferred.promise;
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    expect(screen.getByRole('button', { name: /Checking Status…/i })).toBeDisabled();

    act(() => {
      clearPendingSimulation('demo', 'stale-notfound-req');
    });

    expect(statusSignal?.aborted).toBe(true);
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();

    await act(async () => {
      statusDeferred.resolve(
        new Response(
          JSON.stringify({
            status: 'not_found',
            requestId: 'stale-notfound-req',
            match: { ...MATCH, seq: 4 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
      await Promise.resolve();
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();
    expect(onMatchUpdated).not.toHaveBeenCalled();
  });

  it('ignores delayed status lookup and fallback errors when the pending request disappears', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };

    // Case A: status lookup fails after request disappears -> must NOT fall back to fetchMatches or show alert
    const statusDeferredA = createDeferred<Response>();
    const onMatchUpdatedA = vi.fn();
    writePendingSimulation({
      matchId: 'demo',
      requestId: 'stale-err-status-req',
      preSubmitSeq: 3,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:00.000Z',
    });

    const fetchMockA = vi.fn((input: RequestInfo | URL) => {
      if (String(input) === '/api/matches/demo/simulate/stale-err-status-req') {
        return statusDeferredA.promise;
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });
    globalThis.fetch = fetchMockA;

    const { unmount } = render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdatedA}
      />
    );

    act(() => {
      clearPendingSimulation('demo', 'stale-err-status-req');
    });

    await act(async () => {
      statusDeferredA.reject(new TypeError('Status request failed'));
      await Promise.resolve();
    });

    expect(
      fetchMockA.mock.calls.filter(([url]) => String(url) === '/api/matches')
    ).toHaveLength(0);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();
    expect(onMatchUpdatedA).not.toHaveBeenCalled();

    unmount();

    // Case B: status lookup already fell back to fetchMatches; request disappears while fetchMatches is pending
    const statusDeferredB = createDeferred<Response>();
    const matchesDeferredB = createDeferred<Response>();
    let matchesSignal: AbortSignal | undefined;
    const onMatchUpdatedB = vi.fn();

    writePendingSimulation({
      matchId: 'demo',
      requestId: 'stale-err-fallback-req',
      preSubmitSeq: 3,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:00.000Z',
    });

    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/matches/demo/simulate/stale-err-fallback-req') {
        return statusDeferredB.promise;
      }
      if (url === '/api/matches') {
        matchesSignal = init?.signal ?? undefined;
        return matchesDeferredB.promise;
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdatedB}
      />
    );

    await act(async () => {
      statusDeferredB.reject(new TypeError('Status unavailable'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(matchesSignal).toBeDefined();
    });
    expect(matchesSignal?.aborted).toBe(false);

    act(() => {
      clearPendingSimulation('demo', 'stale-err-fallback-req');
    });

    expect(matchesSignal?.aborted).toBe(true);
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();

    await act(async () => {
      matchesDeferredB.reject(new TypeError('Fallback failed'));
      await Promise.resolve();
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();
    expect(onMatchUpdatedB).not.toHaveBeenCalled();
  });

  it('invalidates reconciliation before simulatingRef early return when request clears during post-failure reconciliation', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const postDeferred = createDeferred<Response>();
    const statusDeferred = createDeferred<Response>();
    let statusSignal: AbortSignal | undefined;
    let submittedRequestId = '';

    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/matches/demo/simulate' && init?.method === 'POST') {
        const headers = new Headers(init.headers);
        submittedRequestId = headers.get('idempotency-key') ?? '';
        return postDeferred.promise;
      }
      if (url.startsWith('/api/matches/demo/simulate/')) {
        statusSignal = init?.signal ?? undefined;
        return statusDeferred.promise;
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Simulate Next Ball/i }));
    expect(submittedRequestId).toBeTruthy();

    await act(async () => {
      postDeferred.reject(new TypeError('Failed to fetch'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(statusSignal).toBeDefined();
    });
    expect(statusSignal?.aborted).toBe(false);

    // Clear the request externally while handleSimulate is still awaiting reconcilePendingSimulation
    act(() => {
      clearPendingSimulation('demo', submittedRequestId);
    });

    expect(statusSignal?.aborted).toBe(true);

    await act(async () => {
      statusDeferred.resolve(
        new Response(
          JSON.stringify({
            status: 'pending',
            requestId: submittedRequestId,
            match: MATCH,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
      await Promise.resolve();
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();
  });

  it('preserves normal reconciliation for a genuinely pending request when a sibling request is cleared', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const statusDeferred = createDeferred<Response>();
    let statusSignal: AbortSignal | undefined;
    const onMatchUpdated = vi.fn();

    writePendingSimulation({
      matchId: 'demo',
      requestId: 'genuine-req-1',
      preSubmitSeq: 3,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:01.000Z',
    });
    writePendingSimulation({
      matchId: 'demo',
      requestId: 'sibling-req-2',
      preSubmitSeq: 3,
      preSubmitCycle: 1,
      createdAt: '2026-12-22T08:00:02.000Z',
    });

    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/matches/demo/simulate/genuine-req-1') {
        statusSignal = init?.signal ?? undefined;
        return statusDeferred.promise;
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={buildPopulatedStream()}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    expect(screen.getByRole('button', { name: /Checking Status…/i })).toBeDisabled();
    expect(statusSignal?.aborted).toBe(false);

    // Clearing a sibling request must NOT abort reconciliation for genuine-req-1
    act(() => {
      clearPendingSimulation('demo', 'sibling-req-2');
    });
    expect(statusSignal?.aborted).toBe(false);

    await act(async () => {
      statusDeferred.resolve(
        new Response(
          JSON.stringify({
            status: 'pending',
            requestId: 'genuine-req-1',
            match: MATCH,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText(/is still processing on the server/i)).toBeInTheDocument();
    });
    expect(onMatchUpdated).toHaveBeenCalledWith(MATCH);
    expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Retry Pending Request/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Refresh Match State/i })).toBeInTheDocument();
  });

  it('does not emit a pre-reset POST /simulate match snapshot after rollbackEpoch advances, while accepting post-reset updates', async () => {
    const adminUser: PublicUser = {
      id: 'a1',
      email: 'admin@example.com',
      name: 'Match Admin',
      role: 'admin',
      tokenVersion: 0,
    };
    const postDeferred = createDeferred<Response>();
    const postResetMatch: SerializedMatch = {
      ...MATCH,
      cycle: 1,
      seq: 0,
      innings1: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
      updatedAt: '2026-12-22T09:05:00.000Z',
    };
    const postResetDelivered: SerializedMatch = {
      ...postResetMatch,
      seq: 1,
      legalBallsInOver: 1,
      innings1: { runs: 4, wickets: 0, legalBalls: 1, oversDisplay: '0.1', runRate: 24 },
      updatedAt: '2026-12-22T09:06:00.000Z',
    };

    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => postDeferred.promise)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ball: { ...buildPopulatedStream().balls[0], seq: 1, ballInOver: 1 },
            match: postResetDelivered,
            replayed: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
    globalThis.fetch = fetchMock;

    const onMatchUpdated = vi.fn();
    const { rerender } = render(
      <LiveMatchCentrePage
        matchId="demo"
        stream={{ ...buildPopulatedStream(), rollbackEpoch: 0 }}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Simulate Next Ball/i }));

    // An accepted reset advances rollbackEpoch while the pre-reset POST is still in flight
    rerender(
      <LiveMatchCentrePage
        matchId="demo"
        stream={{ ...createInitialMatchStreamState(postResetMatch), rollbackEpoch: 1 }}
        connectionStatus="live"
        reconnectAttempt={0}
        connectionError={null}
        onRetryConnection={vi.fn()}
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={adminUser}
        token="admin-token"
        onMatchUpdated={onMatchUpdated}
      />
    );

    // Resolve the stale pre-reset POST with a higher pre-reset seq=4
    await act(async () => {
      postDeferred.resolve(
        new Response(
          JSON.stringify({
            ball: { ...buildPopulatedStream().balls[0], seq: 4, ballInOver: 4 },
            match: { ...MATCH, seq: 4, legalBallsInOver: 4 },
            replayed: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Simulate Next Ball/i })).toBeEnabled();
    });
    expect(onMatchUpdated).not.toHaveBeenCalled();

    // A genuinely post-reset simulation request DOES emit its snapshot
    fireEvent.click(screen.getByRole('button', { name: /Simulate Next Ball/i }));
    await waitFor(() => {
      expect(onMatchUpdated).toHaveBeenCalledWith(postResetDelivered);
    });
  });
});
