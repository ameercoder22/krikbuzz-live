import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import App, { parseRoute } from '../App';
import { DashboardPage } from '../pages/DashboardPage';
import type { SerializedMatch } from '../types/api';

const REAL_DEMO_MATCH: SerializedMatch = {
  id: 'demo',
  title: 'India vs Australia — Live Demo T20',
  status: 'live',
  seq: 42,
  cycle: 2,
  innings: 2,
  over: 3,
  legalBallsInOver: 2,
  currentOverRuns: 7,
  teamA: 'India',
  teamB: 'Australia',
  battingTeam: 'Australia',
  bowlingTeam: 'India',
  innings1: { runs: 48, wickets: 2, legalBalls: 30, oversDisplay: '5.0', runRate: 9.6 },
  innings2: { runs: 22, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 9.43 },
  striker: 'T. Head',
  nonStriker: 'S. Smith',
  bowler: 'J. Bumrah',
  batterStats: [{ name: 'T. Head', runs: 14, balls: 8, fours: 2, sixes: 0, out: false }],
  bowlerStats: [{ name: 'J. Bumrah', legalBalls: 8, runsConceded: 10, wickets: 1 }],
  target: 49,
  oldestRetainedSeq: 1,
  updatedAt: '2026-12-22T08:00:00.000Z',
};

describe('DashboardPage', () => {
  it('renders real match telemetry and zero Stitch placeholder data', () => {
    const onOpenMatch = vi.fn();
    render(
      <DashboardPage
        matches={[REAL_DEMO_MATCH]}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onOpenMatch={onOpenMatch}
      />
    );

    expect(screen.getByText('India vs Australia — Live Demo T20')).toBeInTheDocument();
    expect(screen.getByText('22/1')).toBeInTheDocument();
    expect(screen.getByText('48/2')).toBeInTheDocument();
    expect(screen.getByText('TARGET 49')).toBeInTheDocument();
    expect(screen.getByText('Australia need 27 runs')).toBeInTheDocument();
    expect(screen.getByText('OV 2.2')).toBeInTheDocument();
    expect(screen.queryByText('OV 3.2')).not.toBeInTheDocument();
    expect(screen.getByText('1 LIVE')).toBeInTheDocument();

    // Verify no Stitch placeholder content leaks into production
    expect(screen.queryByText(/Aarav Mehta/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/ENG vs SA/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/MI vs CSK/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Win Probability/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/184\/4/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Open Match Centre/i }));
    expect(onOpenMatch).toHaveBeenCalledWith('demo');
  });

  it('shows loading skeleton, error banner with retry, and empty state', () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <DashboardPage matches={[]} loading={true} error={null} onRetry={onRetry} onOpenMatch={vi.fn()} />
    );
    expect(screen.getByRole('status', { name: /Loading featured match/i })).toBeInTheDocument();

    rerender(
      <DashboardPage
        matches={[]}
        loading={false}
        error="Database unavailable"
        onRetry={onRetry}
        onOpenMatch={vi.fn()}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Database unavailable');
    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <DashboardPage matches={[]} loading={false} error={null} onRetry={onRetry} onOpenMatch={vi.fn()} />
    );
    expect(screen.getByText('No matches available')).toBeInTheDocument();
  });

  it('filters matches by search query', () => {
    render(
      <DashboardPage
        matches={[REAL_DEMO_MATCH]}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onOpenMatch={vi.fn()}
      />
    );

    const searchInput = screen.getByLabelText(/Search matches/i);
    fireEvent.change(searchInput, { target: { value: 'nonexistent' } });
    expect(screen.getByText('No matching fixtures')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Clear Search/i }));
    expect(screen.getByText('India vs Australia — Live Demo T20')).toBeInTheDocument();
  });
});

describe('Auth integration', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
    // Polyfill showModal/close for jsdom <dialog>
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function () {
        this.setAttribute('open', '');
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function () {
        this.removeAttribute('open');
        this.dispatchEvent(new Event('close'));
      };
    }
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('restores session via GET /api/auth/me and clears token on 401', async () => {
    window.localStorage.setItem('krikbuzz_auth_token', 'stale-token');
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/me') {
        return new Response(JSON.stringify({ error: 'Invalid or expired token' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ matches: [REAL_DEMO_MATCH] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    render(<App />);

    await waitFor(() => {
      expect(window.localStorage.getItem('krikbuzz_auth_token')).toBeNull();
    });
    expect(screen.getAllByRole('button', { name: /^Sign In$/i }).length).toBeGreaterThan(0);
  });

  it('logs in via POST /api/auth/login and displays real authenticated user', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/matches') {
        return new Response(JSON.stringify({ matches: [REAL_DEMO_MATCH] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/auth/login' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            token: 'jwt-valid-token',
            user: { id: 'u1', email: 'fan@example.com', name: 'Riya Verma', role: 'fan', tokenVersion: 0 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === '/api/auth/me') {
        return new Response(
          JSON.stringify({
            user: { id: 'u1', email: 'fan@example.com', name: 'Riya Verma', role: 'fan', tokenVersion: 0 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    });
    globalThis.fetch = fetchMock;

    render(<App />);

    fireEvent.click(screen.getAllByRole('button', { name: /^Sign In$/i })[0]);
    fireEvent.change(screen.getByLabelText(/Email address/i), {
      target: { value: 'fan@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/^Password$/i), {
      target: { value: 'secret123' },
    });
    const submitButtons = screen.getAllByRole('button', { name: /^Sign In$/i });
    fireEvent.click(submitButtons[submitButtons.length - 1]);

    await waitFor(() => {
      expect(screen.getByText('Riya Verma')).toBeInTheDocument();
    });
    expect(window.localStorage.getItem('krikbuzz_auth_token')).toBe('jwt-valid-token');
  });

  it('parseRoute guards decodeURIComponent and falls back safely on malformed URLs', () => {
    expect(parseRoute('/matches/demo')).toEqual({ navId: 'match', matchId: 'demo' });
    expect(parseRoute('/matches/%E0%A4%A')).toEqual({ navId: 'dashboard' });
    expect(parseRoute('/matches/%ZZ')).toEqual({ navId: 'dashboard' });
  });

  it('AuthModal wires tabs to tabpanels and keeps focus on tab when switching modes', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ matches: [REAL_DEMO_MATCH] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    render(<App />);
    fireEvent.click(screen.getAllByRole('button', { name: /^Sign In$/i })[0]);

    const loginTab = screen.getByRole('tab', { name: 'Log In' });
    const signupTab = screen.getByRole('tab', { name: 'Sign Up' });
    const loginPanel = document.getElementById('auth-mode-panel-login');
    const signupPanel = document.getElementById('auth-mode-panel-signup');

    expect(loginTab).toHaveAttribute('aria-controls', 'auth-mode-panel-login');
    expect(signupTab).toHaveAttribute('aria-controls', 'auth-mode-panel-signup');
    expect(loginPanel).toHaveAttribute('role', 'tabpanel');
    expect(loginPanel).toHaveAttribute('aria-labelledby', 'auth-mode-tab-login');
    expect(signupPanel).toHaveAttribute('role', 'tabpanel');
    expect(signupPanel).toHaveAttribute('aria-labelledby', 'auth-mode-tab-signup');
    expect(loginPanel).not.toHaveAttribute('hidden');
    expect(signupPanel).toHaveAttribute('hidden');
    expect(loginPanel).not.toHaveAttribute('tabindex');
    expect(loginPanel?.className).not.toContain('focus:outline-none');

    // Initial open focus moves to email input (first focusable field in login panel)
    expect(screen.getByLabelText(/Email address/i)).toHaveFocus();
    const firstLoginFocusable = loginPanel?.querySelector<HTMLElement>(
      'input, button, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'
    );
    expect(firstLoginFocusable?.id).toBe('auth-email');

    // Switching tabs with keyboard keeps focus on the newly active tab
    loginTab.focus();
    fireEvent.keyDown(loginTab, { key: 'ArrowRight' });

    expect(signupTab).toHaveAttribute('aria-selected', 'true');
    expect(signupTab).toHaveFocus();
    const activeSignupPanel = document.getElementById('auth-mode-panel-signup');
    expect(activeSignupPanel).not.toHaveAttribute('hidden');
    expect(activeSignupPanel).not.toHaveAttribute('tabindex');
    expect(activeSignupPanel?.className).not.toContain('focus:outline-none');
    expect(document.getElementById('auth-mode-panel-login')).toHaveAttribute('hidden');
    const firstSignupFocusable = activeSignupPanel?.querySelector<HTMLElement>(
      'input, button, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'
    );
    expect(firstSignupFocusable?.id).toBe('auth-name');

    // Verify ArrowLeft, End, Home keyboard navigation
    fireEvent.keyDown(signupTab, { key: 'ArrowLeft' });
    expect(loginTab).toHaveAttribute('aria-selected', 'true');
    expect(loginTab).toHaveFocus();

    fireEvent.keyDown(loginTab, { key: 'End' });
    expect(signupTab).toHaveAttribute('aria-selected', 'true');
    expect(signupTab).toHaveFocus();

    fireEvent.keyDown(signupTab, { key: 'Home' });
    expect(loginTab).toHaveAttribute('aria-selected', 'true');
    expect(loginTab).toHaveFocus();
  });

  it('DashboardPage preserves native modified and middle clicks on secondary match links', () => {
    const secondMatch: SerializedMatch = {
      ...REAL_DEMO_MATCH,
      id: 'match-2',
      title: 'Second Live Match',
    };
    const onOpenMatch = vi.fn();
    render(
      <DashboardPage
        matches={[REAL_DEMO_MATCH, secondMatch]}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onOpenMatch={onOpenMatch}
      />
    );

    const link = screen.getByRole('link', { name: /Second Live Match/i });

    // Modified clicks & middle click should NOT trigger client navigation
    fireEvent.click(link, { ctrlKey: true });
    fireEvent.click(link, { metaKey: true });
    fireEvent.click(link, { shiftKey: true });
    fireEvent.click(link, { altKey: true });
    fireEvent.click(link, { button: 1 });
    expect(onOpenMatch).not.toHaveBeenCalled();

    // Normal left click triggers client navigation
    fireEvent.click(link, { button: 0 });
    expect(onOpenMatch).toHaveBeenCalledTimes(1);
    expect(onOpenMatch).toHaveBeenCalledWith('match-2');
  });

  it('App ignores stale timestamp update at equal cycle & seq and accepts newer/equal/absent timestamp updates', async () => {
    const newerMatch: SerializedMatch = {
      ...REAL_DEMO_MATCH,
      cycle: 2,
      seq: 42,
      updatedAt: '2026-12-22T08:10:00.000Z',
      innings2: { runs: 22, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 9.43 },
    };
    const staleSameSeq: SerializedMatch = {
      ...newerMatch,
      updatedAt: '2026-12-22T08:09:00.000Z',
      innings2: { runs: 15, wickets: 0, legalBalls: 14, oversDisplay: '2.2', runRate: 6.43 },
    };
    const equalTsSameSeq: SerializedMatch = {
      ...newerMatch,
      updatedAt: '2026-12-22T08:10:00.000Z',
      innings2: { runs: 25, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 10.71 },
    };
    const absentTsSameSeq: SerializedMatch = {
      ...newerMatch,
      updatedAt: '',
      innings2: { runs: 28, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 12 },
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/matches') {
        return new Response(JSON.stringify({ matches: [newerMatch] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    const originalWs = globalThis.WebSocket;
    let latestSocket: FakeAppWs | null = null;
    class FakeAppWs {
      readyState = 1;
      onopen: ((ev: Event) => void) | null = null;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onclose: ((ev: CloseEvent) => void) | null = null;
      constructor() {
        latestSocket = this;
      }
      emitMessage(data: unknown) {
        this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }));
      }
      close() {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = FakeAppWs as unknown as typeof WebSocket;

    try {
      window.history.replaceState(null, '', '/');
      render(<App />);

      await waitFor(() => {
        expect(screen.getByText('22/1')).toBeInTheDocument();
      });
      await waitFor(() => {
        expect(latestSocket).not.toBeNull();
      });

      // Stale timestamp at equal cycle & seq must NOT overwrite Dashboard score
      latestSocket!.emitMessage({
        type: 'score',
        matchId: 'demo',
        seq: 42,
        match: staleSameSeq,
      });
      await waitFor(() => {
        expect(screen.getByText('22/1')).toBeInTheDocument();
      });
      expect(screen.queryByText('15/0')).not.toBeInTheDocument();

      // Equal timestamp update at equal cycle & seq IS accepted
      latestSocket!.emitMessage({
        type: 'score',
        matchId: 'demo',
        seq: 42,
        match: equalTsSameSeq,
      });
      await waitFor(() => {
        expect(screen.getByText('25/1')).toBeInTheDocument();
      });

      // Absent timestamp update at equal cycle & seq IS accepted
      latestSocket!.emitMessage({
        type: 'live',
        matchId: 'demo',
        seq: 42,
        match: absentTsSameSeq,
      });
      await waitFor(() => {
        expect(screen.getByText('28/1')).toBeInTheDocument();
      });
    } finally {
      globalThis.WebSocket = originalWs;
    }
  });

  it('App propagates accepted intentional reset and ahead rollback to Dashboard while rejecting ordinary stale snapshots', async () => {
    const initialMatch: SerializedMatch = {
      ...REAL_DEMO_MATCH,
      cycle: 2,
      seq: 25,
      updatedAt: '2026-12-22T09:00:00.000Z',
      innings2: { runs: 22, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 9.43 },
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/matches') {
        return new Response(JSON.stringify({ matches: [initialMatch] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    const originalWs = globalThis.WebSocket;
    let latestSocket: FakeAppWs | null = null;
    class FakeAppWs {
      readyState = 1;
      onopen: ((ev: Event) => void) | null = null;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onclose: ((ev: CloseEvent) => void) | null = null;
      constructor() {
        latestSocket = this;
      }
      emitMessage(data: unknown) {
        this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }));
      }
      close() {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = FakeAppWs as unknown as typeof WebSocket;

    try {
      window.history.replaceState(null, '', '/');
      render(<App />);

      await waitFor(() => {
        expect(screen.getByText('22/1')).toBeInTheDocument();
      });
      await waitFor(() => {
        expect(latestSocket).not.toBeNull();
      });

      // Ordinary delayed older-cycle snapshot must be rejected
      latestSocket!.emitMessage({
        type: 'score',
        matchId: 'demo',
        seq: 15,
        match: {
          ...initialMatch,
          cycle: 1,
          seq: 15,
          updatedAt: '2026-12-22T09:01:00.000Z',
          innings2: { runs: 11, wickets: 0, legalBalls: 6, oversDisplay: '1.0', runRate: 11 },
        },
      });
      // Stale-timestamp seq=0 resync must be rejected
      latestSocket!.emitMessage({
        type: 'resync',
        matchId: 'demo',
        seq: 0,
        match: {
          ...initialMatch,
          cycle: 1,
          seq: 0,
          oldestRetainedSeq: 1,
          updatedAt: '2026-12-22T08:00:00.000Z',
          innings1: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
          innings2: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
          innings: 1,
          battingTeam: 'India',
          bowlingTeam: 'Australia',
        },
      });
      await waitFor(() => {
        expect(screen.getByText('22/1')).toBeInTheDocument();
      });
      expect(screen.queryByText('11/0')).not.toBeInTheDocument();
      expect(screen.queryByText('0/0')).not.toBeInTheDocument();

      // Intentional server reset to cycle 1 / seq 0 with newer timestamp MUST propagate to Dashboard
      latestSocket!.emitMessage({
        type: 'resync',
        matchId: 'demo',
        seq: 0,
        match: {
          ...initialMatch,
          cycle: 1,
          seq: 0,
          oldestRetainedSeq: 1,
          updatedAt: '2026-12-22T09:05:00.000Z',
          innings: 1,
          battingTeam: 'India',
          bowlingTeam: 'Australia',
          innings1: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
          innings2: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
          target: null,
        },
      });
      await waitFor(() => {
        expect(screen.getByText('0/0')).toBeInTheDocument();
      });
      expect(screen.queryByText('22/1')).not.toBeInTheDocument();

      // Advance back up, then verify explicit reason: 'ahead' rollback propagates to Dashboard
      latestSocket!.emitMessage({
        type: 'score',
        matchId: 'demo',
        seq: 10,
        match: {
          ...initialMatch,
          cycle: 2,
          seq: 10,
          updatedAt: '2026-12-22T09:06:00.000Z',
          innings: 1,
          battingTeam: 'India',
          bowlingTeam: 'Australia',
          innings1: { runs: 19, wickets: 2, legalBalls: 6, oversDisplay: '1.0', runRate: 19 },
          innings2: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
          target: null,
        },
      });
      await waitFor(() => {
        expect(screen.getByText('19/2')).toBeInTheDocument();
      });

      latestSocket!.emitMessage({
        type: 'resync',
        matchId: 'demo',
        seq: 5,
        reason: 'ahead',
        match: {
          ...initialMatch,
          cycle: 1,
          seq: 5,
          oldestRetainedSeq: 1,
          updatedAt: '2026-12-22T09:07:00.000Z',
          innings: 1,
          battingTeam: 'India',
          bowlingTeam: 'Australia',
          innings1: { runs: 7, wickets: 0, legalBalls: 5, oversDisplay: '0.5', runRate: 8.4 },
          innings2: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
          target: null,
        },
      });
      await waitFor(() => {
        expect(screen.getByText('7/0')).toBeInTheDocument();
      });

      // Ordinary delayed snapshot older than the rollback target is still rejected
      latestSocket!.emitMessage({
        type: 'score',
        matchId: 'demo',
        seq: 3,
        match: {
          ...initialMatch,
          cycle: 1,
          seq: 3,
          updatedAt: '2026-12-22T09:08:00.000Z',
          innings: 1,
          battingTeam: 'India',
          bowlingTeam: 'Australia',
          innings1: { runs: 2, wickets: 0, legalBalls: 3, oversDisplay: '0.3', runRate: 4 },
          innings2: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
          target: null,
        },
      });
      await waitFor(() => {
        expect(screen.getByText('7/0')).toBeInTheDocument();
      });
      expect(screen.queryByText('2/0')).not.toBeInTheDocument();
    } finally {
      globalThis.WebSocket = originalWs;
    }
  });

  it('App keeps cached Dashboard snapshot aligned across absent-timestamp and older-timestamp equal-version live snapshots', async () => {
    const initialCached: SerializedMatch = {
      ...REAL_DEMO_MATCH,
      cycle: 2,
      seq: 42,
      updatedAt: '2026-12-22T08:10:00.000Z',
      innings2: { runs: 22, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 9.43 },
    };
    const absentTsUpdate: SerializedMatch = {
      ...initialCached,
      updatedAt: '',
      innings2: { runs: 28, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 12 },
    };
    const olderTsAfterAbsent: SerializedMatch = {
      ...initialCached,
      updatedAt: '2026-12-22T08:09:00.000Z',
      innings2: { runs: 30, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 12.86 },
    };
    const staleOlderTs: SerializedMatch = {
      ...initialCached,
      updatedAt: '2026-12-22T08:08:00.000Z',
      innings2: { runs: 19, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 8.14 },
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/matches') {
        return new Response(JSON.stringify({ matches: [initialCached] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    const originalWs = globalThis.WebSocket;
    let latestSocket: FakeAppWs | null = null;
    class FakeAppWs {
      readyState = 1;
      onopen: ((ev: Event) => void) | null = null;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onclose: ((ev: CloseEvent) => void) | null = null;
      constructor() {
        latestSocket = this;
      }
      emitMessage(data: unknown) {
        this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }));
      }
      close() {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = FakeAppWs as unknown as typeof WebSocket;

    try {
      window.history.replaceState(null, '', '/');
      render(<App />);

      // 1. Initial cached score: 22/1 at 08:10
      await waitFor(() => {
        expect(screen.getByText('22/1')).toBeInTheDocument();
      });
      await waitFor(() => {
        expect(latestSocket).not.toBeNull();
      });

      // 2. Equal-version snapshot without a timestamp: 28/1
      latestSocket!.emitMessage({
        type: 'score',
        matchId: 'demo',
        seq: 42,
        match: absentTsUpdate,
      });
      await waitFor(() => {
        expect(screen.getByText('28/1')).toBeInTheDocument();
      });

      // 3. Equal-version snapshot at 08:09: 30/1 (must NOT compare against 08:10 ancestor and revert to 22/1)
      latestSocket!.emitMessage({
        type: 'score',
        matchId: 'demo',
        seq: 42,
        match: olderTsAfterAbsent,
      });
      await waitFor(() => {
        expect(screen.getByText('30/1')).toBeInTheDocument();
      });
      expect(screen.queryByText('22/1')).not.toBeInTheDocument();

      // 4. Subsequent strictly older equal-version snapshot at 08:08 is still rejected
      latestSocket!.emitMessage({
        type: 'score',
        matchId: 'demo',
        seq: 42,
        match: staleOlderTs,
      });
      await waitFor(() => {
        expect(screen.getByText('30/1')).toBeInTheDocument();
      });
      expect(screen.queryByText('19/1')).not.toBeInTheDocument();
    } finally {
      globalThis.WebSocket = originalWs;
    }
  });

  it('App rejects pre-reset HTTP snapshot completions after an accepted reset while accepting genuinely post-reset updates', async () => {
    const preResetMatch: SerializedMatch = {
      ...REAL_DEMO_MATCH,
      cycle: 2,
      seq: 25,
      updatedAt: '2026-12-22T09:00:00.000Z',
      innings2: { runs: 22, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 9.43 },
    };
    const resetMatch: SerializedMatch = {
      ...REAL_DEMO_MATCH,
      cycle: 1,
      seq: 0,
      oldestRetainedSeq: 1,
      innings: 1,
      battingTeam: 'India',
      bowlingTeam: 'Australia',
      updatedAt: '2026-12-22T09:05:00.000Z',
      innings1: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
      innings2: { runs: 0, wickets: 0, legalBalls: 0, oversDisplay: '0.0', runRate: 0 },
      target: null,
    };
    const postResetWs: SerializedMatch = {
      ...resetMatch,
      seq: 2,
      updatedAt: '2026-12-22T09:06:00.000Z',
      innings1: { runs: 6, wickets: 0, legalBalls: 2, oversDisplay: '0.2', runRate: 18 },
    };
    const postResetHttp: SerializedMatch = {
      ...resetMatch,
      seq: 3,
      updatedAt: '2026-12-22T09:07:00.000Z',
      innings1: { runs: 10, wickets: 0, legalBalls: 3, oversDisplay: '0.3', runRate: 20 },
    };

    let resolveInitialMatches!: (res: Response) => void;
    let matchesCalls = 0;
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      if (String(input) === '/api/matches') {
        matchesCalls += 1;
        if (matchesCalls === 1) {
          return new Promise<Response>((resolve) => {
            resolveInitialMatches = resolve;
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify({ matches: [postResetHttp] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    const originalWs = globalThis.WebSocket;
    let latestSocket: FakeAppWs | null = null;
    class FakeAppWs {
      readyState = 1;
      onopen: ((ev: Event) => void) | null = null;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onclose: ((ev: CloseEvent) => void) | null = null;
      constructor() {
        latestSocket = this;
      }
      emitMessage(data: unknown) {
        this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }));
      }
      close() {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = FakeAppWs as unknown as typeof WebSocket;

    try {
      window.history.replaceState(null, '', '/matches/demo');
      render(<App />);

      await waitFor(() => {
        expect(latestSocket).not.toBeNull();
      });

      // Deliver pre-reset score, then intentional reset while initial GET /api/matches is pending
      act(() => {
        latestSocket!.emitMessage({
          type: 'score',
          matchId: 'demo',
          seq: 25,
          match: preResetMatch,
        });
        latestSocket!.emitMessage({
          type: 'resync',
          matchId: 'demo',
          seq: 0,
          match: resetMatch,
        });
      });

      await waitFor(() => {
        expect(screen.getByText('0/0')).toBeInTheDocument();
      });

      // Resolve the stale pre-reset HTTP request with higher pre-reset cycle/seq
      await act(async () => {
        resolveInitialMatches(
          new Response(JSON.stringify({ matches: [preResetMatch] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      // Neither LiveMatchCentre stream nor Dashboard cache may revert to 22/1
      expect(screen.getByText('0/0')).toBeInTheDocument();
      expect(screen.queryByText('22/1')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('link', { name: /Dashboard/i }));
      await waitFor(() => {
        expect(screen.getByText('0/0')).toBeInTheDocument();
      });
      expect(screen.queryByText('22/1')).not.toBeInTheDocument();

      // Genuinely post-reset WS snapshot IS accepted
      act(() => {
        latestSocket!.emitMessage({
          type: 'score',
          matchId: 'demo',
          seq: 2,
          match: postResetWs,
        });
      });
      await waitFor(() => {
        expect(screen.getByText('6/0')).toBeInTheDocument();
      });

      // Genuinely post-reset HTTP refresh IS accepted
      fireEvent.click(screen.getByRole('link', { name: /Live Match Centre|India vs Australia/i }));
      await waitFor(() => {
        expect(screen.getByText('6/0')).toBeInTheDocument();
      });
      expect(screen.queryByText('22/1')).not.toBeInTheDocument();
    } finally {
      globalThis.WebSocket = originalWs;
    }
  });

  it('App resolves early WS vs initial HTTP equal-version hydration deterministically without update loops and preserves later equal-version WS updates', async () => {
    const earlyWsSnapshot: SerializedMatch = {
      ...REAL_DEMO_MATCH,
      cycle: 2,
      seq: 42,
      updatedAt: '2026-12-22T08:10:00.000Z',
      innings2: { runs: 28, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 12 },
    };
    const equalHttpSnapshot: SerializedMatch = {
      ...earlyWsSnapshot,
      innings2: { runs: 22, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 9.43 },
    };
    const laterEqualWsSnapshot: SerializedMatch = {
      ...earlyWsSnapshot,
      innings2: { runs: 31, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 13.29 },
    };

    let resolveInitialMatches!: (res: Response) => void;
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      if (String(input) === '/api/matches') {
        return new Promise<Response>((resolve) => {
          resolveInitialMatches = resolve;
        });
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    const originalWs = globalThis.WebSocket;
    let latestSocket: FakeAppWs | null = null;
    class FakeAppWs {
      readyState = 1;
      onopen: ((ev: Event) => void) | null = null;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onclose: ((ev: CloseEvent) => void) | null = null;
      constructor() {
        latestSocket = this;
      }
      emitMessage(data: unknown) {
        this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }));
      }
      close() {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = FakeAppWs as unknown as typeof WebSocket;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      window.history.replaceState(null, '', '/matches/demo');
      render(<App />);

      await waitFor(() => {
        expect(latestSocket).not.toBeNull();
      });

      // Deliver early WS snapshot before HTTP hydration resolves
      act(() => {
        latestSocket!.emitMessage({
          type: 'score',
          matchId: 'demo',
          seq: 42,
          match: earlyWsSnapshot,
        });
      });

      await waitFor(() => {
        expect(screen.getByText('28/1')).toBeInTheDocument();
      });

      // Resolve HTTP hydration with equal-version, different-content snapshot
      await act(async () => {
        resolveInitialMatches(
          new Response(JSON.stringify({ matches: [equalHttpSnapshot] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      // Deterministic hydration winner (early WS snapshot 28/1) in both stream and cache, no loop
      expect(screen.getByText('28/1')).toBeInTheDocument();
      expect(screen.queryByText('22/1')).not.toBeInTheDocument();
      const hadDepthError = errorSpy.mock.calls.some((args) =>
        args.some((a) => String(a).includes('Maximum update depth'))
      );
      expect(hadDepthError).toBe(false);

      // Navigate to Dashboard and confirm cached snapshot matches stream winner
      fireEvent.click(screen.getByRole('link', { name: /Dashboard/i }));
      await waitFor(() => {
        expect(screen.getByText('28/1')).toBeInTheDocument();
      });
      expect(screen.queryByText('22/1')).not.toBeInTheDocument();

      // Subsequent legitimate equal-version WS update propagates cleanly to cache
      act(() => {
        latestSocket!.emitMessage({
          type: 'live',
          matchId: 'demo',
          seq: 42,
          match: laterEqualWsSnapshot,
        });
      });
      await waitFor(() => {
        expect(screen.getByText('31/1')).toBeInTheDocument();
      });
      expect(screen.queryByText('28/1')).not.toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
      globalThis.WebSocket = originalWs;
    }
  });

  it('App resolves HTTP-first then WS equal-version hydration deterministically without update loops and preserves later equal-version WS updates', async () => {
    const httpSnapshot: SerializedMatch = {
      ...REAL_DEMO_MATCH,
      cycle: 2,
      seq: 42,
      updatedAt: '2026-12-22T08:10:00.000Z',
      innings2: { runs: 22, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 9.43 },
    };
    const equalWsSnapshot: SerializedMatch = {
      ...httpSnapshot,
      innings2: { runs: 28, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 12 },
    };
    const laterEqualWsSnapshot: SerializedMatch = {
      ...httpSnapshot,
      innings2: { runs: 31, wickets: 1, legalBalls: 14, oversDisplay: '2.2', runRate: 13.29 },
    };

    let resolveInitialMatches!: (res: Response) => void;
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      if (String(input) === '/api/matches') {
        return new Promise<Response>((resolve) => {
          resolveInitialMatches = resolve;
        });
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    const originalWs = globalThis.WebSocket;
    let latestSocket: FakeAppWs | null = null;
    class FakeAppWs {
      readyState = 1;
      onopen: ((ev: Event) => void) | null = null;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onclose: ((ev: CloseEvent) => void) | null = null;
      constructor() {
        latestSocket = this;
      }
      emitMessage(data: unknown) {
        this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }));
      }
      close() {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = FakeAppWs as unknown as typeof WebSocket;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      window.history.replaceState(null, '', '/matches/demo');
      render(<App />);

      await waitFor(() => {
        expect(latestSocket).not.toBeNull();
      });

      // Order B: Resolve HTTP hydration FIRST with 22/1
      await act(async () => {
        resolveInitialMatches(
          new Response(JSON.stringify({ matches: [httpSnapshot] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(screen.getByText('22/1')).toBeInTheDocument();
      });

      // Then deliver equal-version WS snapshot 28/1
      act(() => {
        latestSocket!.emitMessage({
          type: 'score',
          matchId: 'demo',
          seq: 42,
          match: equalWsSnapshot,
        });
      });

      await waitFor(() => {
        expect(screen.getByText('28/1')).toBeInTheDocument();
      });
      expect(screen.queryByText('22/1')).not.toBeInTheDocument();
      const hadDepthError = errorSpy.mock.calls.some((args) =>
        args.some((a) => String(a).includes('Maximum update depth'))
      );
      expect(hadDepthError).toBe(false);

      // Navigate to Dashboard and verify cache matches stream (28/1)
      fireEvent.click(screen.getByRole('link', { name: /Dashboard/i }));
      await waitFor(() => {
        expect(screen.getByText('28/1')).toBeInTheDocument();
      });
      expect(screen.queryByText('22/1')).not.toBeInTheDocument();

      // Subsequent legitimate equal-version WS update 31/1 propagates cleanly to cache
      act(() => {
        latestSocket!.emitMessage({
          type: 'live',
          matchId: 'demo',
          seq: 42,
          match: laterEqualWsSnapshot,
        });
      });
      await waitFor(() => {
        expect(screen.getByText('31/1')).toBeInTheDocument();
      });
      expect(screen.queryByText('28/1')).not.toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
      globalThis.WebSocket = originalWs;
    }
  });
});
