import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from '../components/chat/ChatPanel';
import { useMatchSocket, type ConnectionStatus, type WebSocketLike } from '../hooks/useMatchSocket';
import type { PublicUser, SerializedChatMessage } from '../types/api';

const FAN: PublicUser = {
  id: 'u-asha',
  email: 'asha@example.com',
  name: 'Asha',
  role: 'fan',
  tokenVersion: 0,
};

function makeMessage(n: number, overrides: Partial<SerializedChatMessage> = {}): SerializedChatMessage {
  return {
    type: 'chat',
    matchId: 'demo',
    id: `m${n}`,
    userId: 'u-bilal',
    userName: 'Bilal',
    text: `message ${n}`,
    createdAt: new Date(1_800_000_000_000 + n * 1000).toISOString(),
    ...overrides,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Serves chat history on GET and the given handler on POST. */
function mockFetch(history: SerializedChatMessage[], onPost: () => Promise<Response> | Response) {
  const mock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
    init?.method === 'POST' ? onPost() : json({ messages: history })
  );
  global.fetch = mock as unknown as typeof fetch;
  return mock;
}

interface PanelOptions {
  liveChat?: SerializedChatMessage[];
  connectionStatus?: ConnectionStatus;
  user?: PublicUser | null;
  onSignInClick?: () => void;
}

function panel({
  liveChat = [],
  connectionStatus = 'live',
  user = FAN,
  onSignInClick = vi.fn(),
}: PanelOptions = {}) {
  return (
    <ChatPanel
      matchId="demo"
      connectionStatus={connectionStatus}
      liveChat={liveChat}
      user={user}
      token={user ? 'token' : null}
      onSignInClick={onSignInClick}
    />
  );
}

const shownTexts = () => screen.getAllByRole('listitem').map((li) => li.querySelector('p')?.textContent);

async function typeAndSend(text: string) {
  const input = await screen.findByLabelText('Your message');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.submit(input.closest('form')!);
  return input as HTMLInputElement;
}

describe('ChatPanel', () => {
  const originalFetch = global.fetch;
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('lets signed-out fans read but asks them to sign in to post', async () => {
    mockFetch([makeMessage(1)], () => json({}, 500));
    const onSignInClick = vi.fn();
    render(panel({ user: null, onSignInClick }));
    expect(screen.getAllByLabelText('Loading chat messages').length).toBeGreaterThan(0);
    expect(await screen.findByText('message 1')).toBeInTheDocument();
    expect(screen.queryByLabelText('Your message')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(onSignInClick).toHaveBeenCalledTimes(1);
  });

  it('shows an empty state', async () => {
    mockFetch([], () => json({}, 500));
    render(panel());
    expect(await screen.findByText(/No messages yet/)).toBeInTheDocument();
  });

  it('shows a load error and recovers on retry', async () => {
    const mock = vi
      .fn()
      .mockResolvedValueOnce(json({ error: 'Internal server error' }, 500))
      .mockResolvedValue(json({ messages: [makeMessage(1)] }));
    global.fetch = mock as unknown as typeof fetch;
    render(panel());
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('message 1')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('merges history with live messages in order without duplicates', async () => {
    mockFetch([makeMessage(1), makeMessage(2)], () => json({}, 500));
    const { rerender } = render(panel());
    await screen.findByText('message 2');
    rerender(panel({ liveChat: [makeMessage(2), makeMessage(3)] }));
    expect(shownTexts()).toEqual(['message 1', 'message 2', 'message 3']);
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'polite');
  });

  it('sends a message once, shows the sending state and clears the box', async () => {
    let finish!: (res: Response) => void;
    const mock = mockFetch([], () => new Promise<Response>((resolve) => (finish = resolve)));
    const { rerender } = render(panel());
    const input = await typeAndSend('  What a six!  ');
    expect(screen.getByRole('button', { name: /Sending/ })).toBeDisabled();
    fireEvent.submit(input.closest('form')!);

    const saved = makeMessage(5, { userId: FAN.id, userName: 'Asha', text: 'What a six!' });
    await act(async () => finish(json({ message: saved }, 201)));
    expect(input.value).toBe('');
    rerender(panel({ liveChat: [saved] }));
    expect(shownTexts()).toEqual(['What a six!']);
    expect(screen.getByText('Asha (You)')).toBeInTheDocument();

    const posts = mock.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body))).toEqual({ text: 'What a six!' });
  });

  it.each([
    [422, 'Message blocked by moderation. Please keep the chat friendly.'],
    [429, 'You can send 5 messages every 10 seconds. Try again in 4s.'],
  ])('keeps the text and explains a %i response', async (status, error) => {
    mockFetch([], () => json({ error }, status));
    render(panel());
    const input = await typeAndSend('my text');
    expect(await screen.findByRole('alert')).toHaveTextContent(error);
    expect(input.value).toBe('my text');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('asks for a new sign-in on 401 and reports a network failure', async () => {
    mockFetch([], () => json({ error: 'Invalid or expired token' }, 401));
    const { unmount } = render(panel());
    await typeAndSend('hello');
    expect(await screen.findByRole('alert')).toHaveTextContent('session has expired');
    unmount();

    mockFetch([], () => Promise.reject(new TypeError('offline')));
    render(panel());
    await typeAndSend('hello');
    expect(await screen.findByRole('alert')).toHaveTextContent('Check your connection');
  });

  it('reloads history when the socket returns to live, picking up missed messages', async () => {
    const history = [makeMessage(1)];
    mockFetch(history, () => json({}, 500));
    const { rerender } = render(panel());
    await screen.findByText('message 1');
    rerender(panel({ connectionStatus: 'reconnecting' }));
    history.push(makeMessage(2));
    rerender(panel({ connectionStatus: 'live' }));
    expect(await screen.findByText('message 2')).toBeInTheDocument();
  });
});

describe('useMatchSocket live chat', () => {
  it('collects chat messages without touching the match stream', async () => {
    const socket: WebSocketLike = {
      readyState: 1,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      close: vi.fn(),
    };
    const { result } = renderHook(() =>
      useMatchSocket({ matchId: 'demo', wsFactory: () => socket })
    );
    await waitFor(() => expect(socket.onmessage).not.toBeNull());
    const before = result.current.stream;
    act(() => {
      socket.onmessage!({ data: JSON.stringify(makeMessage(1)) } as MessageEvent);
    });
    expect(result.current.liveChat).toEqual([makeMessage(1)]);
    expect(result.current.stream).toBe(before);
  });
});
