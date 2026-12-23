import { render, screen, waitFor, fireEvent } from '@testing-library/react';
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
});
