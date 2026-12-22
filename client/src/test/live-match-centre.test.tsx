import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { LiveMatchCentrePage } from '../pages/LiveMatchCentrePage';
import { createInitialMatchStreamState, applyWsMessage } from '../lib/matchStream';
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

  afterEach(() => {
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
});
