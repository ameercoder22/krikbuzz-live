import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createInitialMatchStreamState, type MatchStreamState } from '../lib/matchStream';
import { PredictionsPage } from '../pages/PredictionsPage';
import { LeaderboardPage } from '../pages/LeaderboardPage';
import type { LeaderboardEntry, PublicUser, SerializedMatch, SerializedPrediction } from '../types/api';

function makeMatch(overrides: Partial<SerializedMatch> = {}): SerializedMatch {
  return {
    id: 'demo',
    title: 'India vs Australia — Live Demo T20',
    status: 'live',
    seq: 6,
    cycle: 1,
    innings: 1,
    over: 2,
    legalBallsInOver: 0,
    currentOverRuns: 0,
    teamA: 'India',
    teamB: 'Australia',
    battingTeam: 'India',
    bowlingTeam: 'Australia',
    innings1: { runs: 10, wickets: 0, legalBalls: 6, oversDisplay: '1.0', runRate: 10 },
    innings2: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
    striker: 'R. Sharma',
    nonStriker: 'V. Kohli',
    bowler: 'P. Cummins',
    batterStats: [{ name: 'R. Sharma', runs: 6, balls: 4, fours: 1, sixes: 0, out: false }],
    bowlerStats: [{ name: 'P. Cummins', legalBalls: 0, runsConceded: 0, wickets: 0 }],
    target: null,
    oldestRetainedSeq: 1,
    openPrediction: { cycle: 1, innings: 1, over: 2 },
    updatedAt: '2026-12-25T10:00:00.000Z',
    ...overrides,
  };
}

const FAN_USER: PublicUser = {
  id: 'u-alice',
  email: 'alice@example.com',
  name: 'Alice',
  role: 'fan',
  tokenVersion: 0,
};

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('PredictionsPage', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('shows sign-in prompt and disables controls when not logged in', () => {
    const onSignInClick = vi.fn();
    const fetchMock = vi.fn();
    global.fetch = fetchMock;

    render(
      <PredictionsPage
        matchId="demo"
        stream={createInitialMatchStreamState(makeMatch())}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={null}
        token={null}
        onSignInClick={onSignInClick}
        onGoToMatch={vi.fn()}
        onGoToLeaderboard={vi.fn()}
      />
    );

    expect(screen.getByText('Sign in to predict')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Innings 1, Over 2' })).toBeInTheDocument();

    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(3);
    for (const radio of radios) {
      expect(radio).toBeDisabled();
    }
    expect(screen.getByRole('button', { name: /Confirm Prediction/i })).toBeDisabled();

    const signInButtons = screen.getAllByRole('button', { name: 'Sign In' });
    signInButtons[0].click();
    expect(onSignInClick).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('supports keyboard selection and submits a prediction, then locks duplicate entry', async () => {
    const createdPrediction: SerializedPrediction = {
      id: 'pred-1',
      matchId: 'demo',
      userId: FAN_USER.id,
      cycle: 1,
      innings: 1,
      over: 2,
      bucket: '6-10',
      points: null,
      scored: false,
      void: false,
      createdAt: '2026-12-25T10:01:00.000Z',
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/predictions') && (!init?.method || init.method === 'GET')) {
        return makeJsonResponse({ predictions: [] });
      }
      if (url.endsWith('/predictions') && init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({ innings: 1, over: 2, bucket: '6-10' });
        return makeJsonResponse({ prediction: createdPrediction }, 201);
      }
      return makeJsonResponse({ error: 'Unexpected request' }, 404);
    });
    global.fetch = fetchMock;

    render(
      <PredictionsPage
        matchId="demo"
        stream={createInitialMatchStreamState(makeMatch())}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        token="jwt-token"
        onSignInClick={vi.fn()}
        onGoToMatch={vi.fn()}
        onGoToLeaderboard={vi.fn()}
      />
    );

    const radios = screen.getAllByRole('radio');
    radios[0].focus();
    fireEvent.keyDown(radios[0], { key: 'ArrowRight' });
    expect(radios[1]).toHaveFocus();
    expect(radios[1]).toHaveAttribute('aria-checked', 'true');

    // Wrap-around check: Left -> 0-5, Left again -> 11+, Right -> 0-5, Right -> 6-10
    fireEvent.keyDown(radios[1], { key: 'ArrowLeft' });
    fireEvent.keyDown(radios[0], { key: 'ArrowLeft' });
    expect(radios[2]).toHaveFocus();
    expect(radios[2]).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(radios[2], { key: 'ArrowRight' });
    fireEvent.keyDown(radios[0], { key: 'ArrowRight' });
    expect(radios[1]).toHaveFocus();
    expect(radios[1]).toHaveAttribute('aria-checked', 'true');

    const confirmBtn = screen.getByRole('button', { name: /Confirm Prediction/i });
    expect(confirmBtn).toBeEnabled();
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(screen.getByText(/Already predicted for Innings 1, Over 2/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Prediction confirmed: 6–10 runs/i)).toBeInTheDocument();
    expect(confirmBtn).toBeDisabled();
    for (const radio of radios) {
      expect(radio).toBeDisabled();
    }
  });

  it('shows already predicted state from existing server predictions and computes scored total points', async () => {
    const existing: SerializedPrediction[] = [
      {
        id: 'p-open',
        matchId: 'demo',
        userId: FAN_USER.id,
        cycle: 1,
        innings: 1,
        over: 2,
        bucket: '11+',
        points: null,
        scored: false,
        void: false,
        createdAt: '2026-12-25T10:02:00.000Z',
      },
      {
        id: 'p-old',
        matchId: 'demo',
        userId: FAN_USER.id,
        cycle: 1,
        innings: 1,
        over: 1,
        bucket: '6-10',
        points: 10,
        scored: true,
        void: false,
        createdAt: '2026-12-25T09:59:00.000Z',
      },
    ];
    global.fetch = vi.fn(async () => makeJsonResponse({ predictions: existing }));

    render(
      <PredictionsPage
        matchId="demo"
        stream={createInitialMatchStreamState(makeMatch())}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        token="jwt-token"
        onSignInClick={vi.fn()}
        onGoToMatch={vi.fn()}
        onGoToLeaderboard={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/Already predicted for Innings 1, Over 2/i)).toBeInTheDocument();
    });
    expect(screen.getByText('10 pts')).toBeInTheDocument();
    expect(screen.getByText('+10 pts · Exact')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Confirm Prediction/i })).toBeDisabled();
  });

  it('shows clear alert on 409 over locked and clears selection when openPrediction advances live', async () => {
    global.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return makeJsonResponse(
          { error: 'Innings 1, Over 2 has already started and is locked' },
          409
        );
      }
      return makeJsonResponse({ predictions: [] });
    });

    const { rerender } = render(
      <PredictionsPage
        matchId="demo"
        stream={createInitialMatchStreamState(makeMatch())}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        token="jwt-token"
        onSignInClick={vi.fn()}
        onGoToMatch={vi.fn()}
        onGoToLeaderboard={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('radio', { name: /Predict 0-5 runs/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Prediction/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Innings 1, Over 2 has already started and is locked'
      );
    });

    // Now select a bucket and simulate live advance of openPrediction from Over 2 -> Over 3
    fireEvent.click(screen.getByRole('radio', { name: /Predict 6-10 runs/i }));
    rerender(
      <PredictionsPage
        matchId="demo"
        stream={createInitialMatchStreamState(
          makeMatch({
            over: 2,
            legalBallsInOver: 1,
            openPrediction: { cycle: 1, innings: 1, over: 3 },
          })
        )}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        token="jwt-token"
        onSignInClick={vi.fn()}
        onGoToMatch={vi.fn()}
        onGoToLeaderboard={vi.fn()}
      />
    );

    expect(
      screen.getByText(/Innings 1, Over 2 is now locked\. Predictions are now open for Innings 1, Over 3\./i)
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Innings 1, Over 3' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Confirm Prediction/i })).toBeDisabled();
  });

  it('shows submit error alert on server failure', async () => {
    global.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return makeJsonResponse({ error: 'Database temporarily unavailable' }, 500);
      }
      return makeJsonResponse({ predictions: [] });
    });

    render(
      <PredictionsPage
        matchId="demo"
        stream={createInitialMatchStreamState(makeMatch())}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        token="jwt-token"
        onSignInClick={vi.fn()}
        onGoToMatch={vi.fn()}
        onGoToLeaderboard={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('radio', { name: /Predict 11\+ runs/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Prediction/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Database temporarily unavailable');
    });
  });

  it('reloads predictions when connection status returns to live after reconnect', async () => {
    let getCount = 0;
    const pendingPrediction: SerializedPrediction = {
      id: 'pred-reconnect',
      matchId: 'demo',
      userId: FAN_USER.id,
      cycle: 1,
      innings: 1,
      over: 1,
      bucket: '0-5',
      points: null,
      scored: false,
      void: false,
      createdAt: '2026-12-25T10:00:00.000Z',
    };
    const scoredPrediction: SerializedPrediction = {
      ...pendingPrediction,
      points: 10,
      scored: true,
    };

    global.fetch = vi.fn(async () => {
      getCount += 1;
      return makeJsonResponse({
        predictions: [getCount === 1 ? pendingPrediction : scoredPrediction],
      });
    });

    const stream = createInitialMatchStreamState(makeMatch());
    const { rerender } = render(
      <PredictionsPage
        matchId="demo"
        stream={stream}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        token="jwt-token"
        onSignInClick={vi.fn()}
        onGoToMatch={vi.fn()}
        onGoToLeaderboard={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(getCount).toBe(1);
      expect(screen.getByText('PENDING')).toBeInTheDocument();
    });

    // Drop to reconnecting -> replaying -> live without incrementing resyncCount
    rerender(
      <PredictionsPage
        matchId="demo"
        stream={stream}
        connectionStatus="reconnecting"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        token="jwt-token"
        onSignInClick={vi.fn()}
        onGoToMatch={vi.fn()}
        onGoToLeaderboard={vi.fn()}
      />
    );
    rerender(
      <PredictionsPage
        matchId="demo"
        stream={stream}
        connectionStatus="replaying"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        token="jwt-token"
        onSignInClick={vi.fn()}
        onGoToMatch={vi.fn()}
        onGoToLeaderboard={vi.fn()}
      />
    );
    expect(getCount).toBe(1);

    rerender(
      <PredictionsPage
        matchId="demo"
        stream={stream}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        token="jwt-token"
        onSignInClick={vi.fn()}
        onGoToMatch={vi.fn()}
        onGoToLeaderboard={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(getCount).toBe(2);
      expect(screen.getByText('+10 pts · Exact')).toBeInTheDocument();
      expect(screen.getByText('10 pts')).toBeInTheDocument();
    });
  });
});

describe('LeaderboardPage', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('renders loading skeleton, then empty state, and handles error + retry recovery', async () => {
    const deferred = makeDeferred<Response>();
    let callCount = 0;

    global.fetch = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) return deferred.promise;
      if (callCount === 2) return Promise.resolve(makeJsonResponse({ error: 'Server error' }, 500));
      return Promise.resolve(makeJsonResponse({ matchId: 'demo', entries: [] }));
    });

    render(
      <LeaderboardPage
        matchId="demo"
        stream={createInitialMatchStreamState(makeMatch())}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        onGoToPredictions={vi.fn()}
        onGoToMatch={vi.fn()}
      />
    );

    expect(screen.getByLabelText('Loading leaderboard standings')).toBeInTheDocument();

    deferred.resolve(makeJsonResponse({ matchId: 'demo', entries: [] }));
    await waitFor(() => {
      expect(screen.getByText('No scored predictions yet')).toBeInTheDocument();
    });

    const { unmount } = render(
      <LeaderboardPage
        matchId="demo-err"
        stream={createInitialMatchStreamState(makeMatch({ id: 'demo-err' }))}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        onGoToPredictions={vi.fn()}
        onGoToMatch={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Server error');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(screen.getAllByText('No scored predictions yet').length).toBeGreaterThanOrEqual(2);
    });
    unmount();
  });

  it('displays rank, name, points, correct, total and highlights the logged-in user', async () => {
    const entries: LeaderboardEntry[] = [
      { rank: 1, userId: 'u-bob', name: 'Bob', points: 20, correct: 2, total: 2 },
      { rank: 2, userId: FAN_USER.id, name: 'Alice', points: 13, correct: 1, total: 2 },
    ];
    global.fetch = vi.fn(async () => makeJsonResponse({ matchId: 'demo', entries }));

    render(
      <LeaderboardPage
        matchId="demo"
        stream={createInitialMatchStreamState(makeMatch())}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        onGoToPredictions={vi.fn()}
        onGoToMatch={vi.fn()}
      />
    );

    const table = await screen.findByRole('table', { name: 'Prediction leaderboard' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3); // header + 2 entries

    expect(within(rows[1]).getByText('#1')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Bob')).toBeInTheDocument();
    expect(within(rows[1]).getByText('20')).toBeInTheDocument();

    expect(rows[2]).toHaveAttribute('data-current-user', 'true');
    expect(within(rows[2]).getByText('Alice')).toBeInTheDocument();
    expect(within(rows[2]).getByText('You')).toBeInTheDocument();
    expect(within(rows[2]).getByText('13')).toBeInTheDocument();
    expect(within(rows[2]).getByText('1')).toBeInTheDocument();
    expect(within(rows[2]).getByText('2')).toBeInTheDocument();
  });

  it('updates live from WS leaderboard message, ignores stale HTTP response, and reloads when status returns to live', async () => {
    const initialHttpDeferred = makeDeferred<Response>();
    const afterReconnectEntries: LeaderboardEntry[] = [
      { rank: 1, userId: FAN_USER.id, name: 'Alice', points: 30, correct: 3, total: 3 },
    ];
    let callCount = 0;

    global.fetch = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) return initialHttpDeferred.promise;
      return Promise.resolve(makeJsonResponse({ matchId: 'demo', entries: afterReconnectEntries }));
    });

    const baseStream: MatchStreamState = createInitialMatchStreamState(makeMatch());
    const { rerender } = render(
      <LeaderboardPage
        matchId="demo"
        stream={baseStream}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        onGoToPredictions={vi.fn()}
        onGoToMatch={vi.fn()}
      />
    );

    // WS leaderboard arrives BEFORE initial HTTP resolves
    const wsEntries: LeaderboardEntry[] = [
      { rank: 1, userId: FAN_USER.id, name: 'Alice', points: 20, correct: 2, total: 2 },
    ];
    const wsStream: MatchStreamState = {
      ...baseStream,
      leaderboard: wsEntries,
      leaderboardVersion: 1,
    };
    rerender(
      <LeaderboardPage
        matchId="demo"
        stream={wsStream}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        onGoToPredictions={vi.fn()}
        onGoToMatch={vi.fn()}
      />
    );

    const table = await screen.findByRole('table', { name: 'Prediction leaderboard' });
    expect(within(table).getByText('20')).toBeInTheDocument();

    // Now the stale initial HTTP response arrives with older points=10 -> MUST be ignored
    initialHttpDeferred.resolve(
      makeJsonResponse({
        matchId: 'demo',
        entries: [
          { rank: 1, userId: FAN_USER.id, name: 'Alice', points: 10, correct: 1, total: 1 },
        ],
      })
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(within(table).getByText('20')).toBeInTheDocument();

    // Reconnect cycle without changing resyncCount: live -> reconnecting -> replaying -> live
    rerender(
      <LeaderboardPage
        matchId="demo"
        stream={wsStream}
        connectionStatus="reconnecting"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        onGoToPredictions={vi.fn()}
        onGoToMatch={vi.fn()}
      />
    );
    rerender(
      <LeaderboardPage
        matchId="demo"
        stream={wsStream}
        connectionStatus="replaying"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        onGoToPredictions={vi.fn()}
        onGoToMatch={vi.fn()}
      />
    );
    expect(callCount).toBe(1);

    rerender(
      <LeaderboardPage
        matchId="demo"
        stream={wsStream}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        onGoToPredictions={vi.fn()}
        onGoToMatch={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(callCount).toBe(2);
      expect(within(table).getByText('30')).toBeInTheDocument();
    });
  });

  it('ignores stale HTTP response on reconnect if a newer WS leaderboard arrives while in flight', async () => {
    const reconnectHttpDeferred = makeDeferred<Response>();
    let callCount = 0;

    global.fetch = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.resolve(
          makeJsonResponse({
            matchId: 'demo',
            entries: [
              { rank: 1, userId: FAN_USER.id, name: 'Alice', points: 10, correct: 1, total: 1 },
            ],
          })
        );
      }
      return reconnectHttpDeferred.promise;
    });

    const baseStream: MatchStreamState = createInitialMatchStreamState(makeMatch());
    const { rerender } = render(
      <LeaderboardPage
        matchId="demo"
        stream={baseStream}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        onGoToPredictions={vi.fn()}
        onGoToMatch={vi.fn()}
      />
    );

    const table = await screen.findByRole('table', { name: 'Prediction leaderboard' });
    expect(within(table).getByText('10')).toBeInTheDocument();

    // Disconnect and reconnect to trigger HTTP reload (callCount === 2, still pending)
    rerender(
      <LeaderboardPage
        matchId="demo"
        stream={baseStream}
        connectionStatus="reconnecting"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        onGoToPredictions={vi.fn()}
        onGoToMatch={vi.fn()}
      />
    );
    rerender(
      <LeaderboardPage
        matchId="demo"
        stream={baseStream}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        onGoToPredictions={vi.fn()}
        onGoToMatch={vi.fn()}
      />
    );
    await waitFor(() => {
      expect(callCount).toBe(2);
    });

    // Newer WS leaderboard arrives while reconnect HTTP fetch is still in flight
    rerender(
      <LeaderboardPage
        matchId="demo"
        stream={{
          ...baseStream,
          leaderboard: [
            { rank: 1, userId: FAN_USER.id, name: 'Alice', points: 40, correct: 4, total: 4 },
          ],
          leaderboardVersion: 1,
        }}
        connectionStatus="live"
        matchesLoading={false}
        matchesError={null}
        onRetryMatches={vi.fn()}
        user={FAN_USER}
        onGoToPredictions={vi.fn()}
        onGoToMatch={vi.fn()}
      />
    );
    expect(within(table).getByText('40')).toBeInTheDocument();

    // Stale reconnect HTTP response resolves with 20 -> MUST be ignored
    reconnectHttpDeferred.resolve(
      makeJsonResponse({
        matchId: 'demo',
        entries: [
          { rank: 1, userId: FAN_USER.id, name: 'Alice', points: 20, correct: 2, total: 2 },
        ],
      })
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(within(table).getByText('40')).toBeInTheDocument();
  });
});
