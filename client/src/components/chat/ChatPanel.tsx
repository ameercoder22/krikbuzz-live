import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { ConnectionStatus } from '../../hooks/useMatchSocket';
import { ApiError, fetchChatHistory, sendChatMessage } from '../../lib/api';
import type { PublicUser, SerializedChatMessage } from '../../types/api';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { InputField } from '../ui/InputField';
import { ErrorBanner, LoadingSkeleton } from '../ui/States';

export const CHAT_MAX_LENGTH = 280;
const NEAR_BOTTOM_PX = 80;

interface ChatPanelProps {
  matchId: string;
  connectionStatus: ConnectionStatus;
  liveChat: SerializedChatMessage[];
  user: PublicUser | null;
  token: string | null;
  onSignInClick: () => void;
}

/** Combines history, live and just-sent messages: one copy per id, oldest first. */
export function mergeChatMessages(...lists: SerializedChatMessage[][]): SerializedChatMessage[] {
  const byId = new Map<string, SerializedChatMessage>();
  for (const message of lists.flat()) byId.set(message.id, message);
  return [...byId.values()].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
  );
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function describeSendError(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Could not send your message. Check your connection.';
  if (err.status === 401) return 'Your session has expired. Please sign in again.';
  return err.message;
}

export function ChatPanel({
  matchId,
  connectionStatus,
  liveChat,
  user,
  token,
  onSignInClick,
}: ChatPanelProps) {
  const [fetched, setFetched] = useState<SerializedChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const inputRef = useRef<HTMLDivElement>(null);
  const isLive = connectionStatus === 'live';

  useEffect(() => {
    setFetched([]);
    setLoading(true);
    setSendError(null);
  }, [matchId]);

  // Loads on open, and again each time the socket returns to live, to pick up missed messages.
  useEffect(() => {
    const controller = new AbortController();
    fetchChatHistory(matchId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setFetched((prev) => mergeChatMessages(prev, res.messages));
        setLoadError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(err instanceof ApiError ? err.message : 'Unable to load chat messages.');
        setLoading(false);
      });
    return () => controller.abort();
  }, [matchId, reloadNonce, isLive]);

  const messages = useMemo(
    () => mergeChatMessages(fetched, liveChat.filter((m) => m.matchId === matchId)),
    [fetched, liveChat, matchId]
  );

  // Follow new messages unless the reader has scrolled up.
  useEffect(() => {
    const list = listRef.current;
    if (list && stickToBottomRef.current) list.scrollTop = list.scrollHeight;
  }, [messages.length]);

  const handleScroll = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    stickToBottomRef.current =
      list.scrollHeight - list.scrollTop - list.clientHeight < NEAR_BOTTOM_PX;
  }, []);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!token || sending || text.length === 0) return;
    setSending(true);
    setSendError(null);
    try {
      const { message } = await sendChatMessage(matchId, text, token);
      stickToBottomRef.current = true;
      setFetched((prev) => mergeChatMessages(prev, [message]));
      setDraft('');
    } catch (err) {
      setSendError(describeSendError(err));
    } finally {
      setSending(false);
      inputRef.current?.querySelector('input')?.focus();
    }
  };

  return (
    <Card className="flex flex-col gap-4 min-w-0" aria-label="Fan chat">
      <header className="flex flex-col gap-1">
        <h2 className="font-title text-title-lg text-on-surface">Fan Chat</h2>
        <p className="font-body text-body-md text-on-surface-variant">
          Live and moderated. Up to 5 messages every 10 seconds.
        </p>
      </header>

      {loadError ? (
        <ErrorBanner
          title="Could not load chat"
          message={loadError}
          onRetry={() => setReloadNonce((n) => n + 1)}
        />
      ) : null}

      <div
        ref={listRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-label="Chat messages"
        aria-busy={loading}
        tabIndex={0}
        className="h-[22rem] md:h-[28rem] overflow-y-auto rounded bg-surface-container-lowest border border-outline-variant/40 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        {loading && messages.length === 0 ? (
          <div className="flex flex-col gap-3">
            <LoadingSkeleton className="h-12 w-3/4" label="Loading chat messages" />
            <LoadingSkeleton className="h-12 w-2/3" label="Loading chat messages" />
          </div>
        ) : null}

        {!loading && !loadError && messages.length === 0 ? (
          <p className="font-body text-body-md text-on-surface-variant text-center py-10">
            No messages yet. Be the first to react to this match.
          </p>
        ) : null}

        <ul className="flex flex-col gap-2.5">
          {messages.map((message) => {
            const isMine = message.userId === user?.id;
            return (
              <li
                key={message.id}
                className={`max-w-[85%] rounded-md px-3 py-2 border ${
                  isMine
                    ? 'self-end bg-primary/15 border-primary/40'
                    : 'self-start bg-surface-container-high border-outline-variant/40'
                }`}
              >
                <div className="flex items-baseline gap-2">
                  <span
                    className={`font-label text-label-lg truncate ${
                      isMine ? 'text-primary' : 'text-secondary'
                    }`}
                  >
                    {message.userName}
                    {isMine ? ' (You)' : ''}
                  </span>
                  <time
                    dateTime={message.createdAt}
                    className="font-mono text-mono-sm text-on-surface-variant tabular-nums shrink-0"
                  >
                    {formatTime(message.createdAt)}
                  </time>
                </div>
                <p className="font-body text-body-md text-on-surface break-words">{message.text}</p>
              </li>
            );
          })}
        </ul>
      </div>

      {user && token ? (
        <form onSubmit={handleSubmit} className="flex items-end gap-2" aria-label="Send a message">
          <div ref={inputRef} className="flex-1 min-w-0">
            <InputField
              label="Your message"
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setSendError(null);
              }}
              maxLength={CHAT_MAX_LENGTH}
              placeholder="Say something about the match"
              autoComplete="off"
              readOnly={sending}
            />
          </div>
          <Button
            type="submit"
            icon="send"
            disabled={sending || draft.trim().length === 0}
            className="shrink-0"
          >
            {sending ? 'Sending…' : 'Send'}
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded bg-surface-container-high border border-outline-variant/40 p-3">
          <p className="font-body text-body-md text-on-surface-variant">Sign in to join the chat.</p>
          <Button variant="secondary" onClick={onSignInClick} className="py-2">
            Sign In
          </Button>
        </div>
      )}

      {sendError ? (
        <p role="alert" className="font-body text-body-md text-error">
          {sendError}
        </p>
      ) : null}
    </Card>
  );
}
