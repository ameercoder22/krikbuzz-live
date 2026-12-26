import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, fetchMatchBalls } from '../lib/api';
import {
  applyHistoryRecoveryError,
  applyMatchSnapshot,
  applyRecoveredBalls,
  applyWsMessage,
  createInitialMatchStreamState,
  getReconnectSince,
  markHistoryRecovering,
  needsHistoryRecovery,
  type ApplyMatchSnapshotOptions,
  type MatchStreamState,
} from '../lib/matchStream';
import type {
  BallsResponse,
  SerializedChatMessage,
  SerializedMatch,
  ServerWsMessage,
} from '../types/api';

export type ConnectionStatus = 'connecting' | 'replaying' | 'live' | 'reconnecting' | 'offline';

const MAX_LIVE_CHAT = 200;
const BACKOFF_STEPS_MS = [1000, 2000, 4000, 8000, 10000];

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

function defaultBuildWsUrl(matchId: string, since: number): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({
    matchId,
    since: String(Math.max(0, since)),
  });
  return `${protocol}//${window.location.host}/ws?${params.toString()}`;
}

const defaultWsFactory: WebSocketFactory = (url) => new WebSocket(url);

export interface UseMatchSocketOptions {
  matchId: string | null;
  initialMatch?: SerializedMatch | null;
  wsFactory?: WebSocketFactory;
  buildUrl?: (matchId: string, since: number) => string;
  fetchBalls?: (matchId: string, since: number, signal?: AbortSignal) => Promise<BallsResponse>;
}

export interface UseMatchSocketResult {
  stream: MatchStreamState;
  /** Chat messages received over the socket since the page opened. */
  liveChat: SerializedChatMessage[];
  connectionStatus: ConnectionStatus;
  reconnectAttempt: number;
  lastError: string | null;
  retryNow: () => void;
  retryHistoryRecovery: () => void;
  applyExternalSnapshot: (match: SerializedMatch, options?: ApplyMatchSnapshotOptions) => void;
  getStreamState: () => MatchStreamState;
}

export function useMatchSocket({
  matchId,
  initialMatch = null,
  wsFactory = defaultWsFactory,
  buildUrl = defaultBuildWsUrl,
  fetchBalls = fetchMatchBalls,
}: UseMatchSocketOptions): UseMatchSocketResult {
  const [stream, setStream] = useState<MatchStreamState>(() =>
    createInitialMatchStreamState(initialMatch)
  );
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>(
    matchId ? 'connecting' : 'offline'
  );
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [lastError, setLastError] = useState<string | null>(null);
  const [liveChat, setLiveChat] = useState<SerializedChatMessage[]>([]);
  const [connectNonce, setConnectNonce] = useState(0);
  const [recoveryNonce, setRecoveryNonce] = useState(0);

  const streamRef = useRef<MatchStreamState>(stream);
  streamRef.current = stream;

  const wsFactoryRef = useRef(wsFactory);
  wsFactoryRef.current = wsFactory;
  const buildUrlRef = useRef(buildUrl);
  buildUrlRef.current = buildUrl;
  const fetchBallsRef = useRef(fetchBalls);
  fetchBallsRef.current = fetchBalls;

  const currentMatchIdRef = useRef<string | null>(matchId);

  // Reset stream when switching to a different matchId
  useEffect(() => {
    if (currentMatchIdRef.current !== matchId) {
      currentMatchIdRef.current = matchId;
      const fresh = createInitialMatchStreamState(initialMatch);
      streamRef.current = fresh;
      setStream(fresh);
      setLiveChat([]);
      setReconnectAttempt(0);
      setLastError(null);
    } else if (initialMatch) {
      setStream((prev) => {
        // Seed only when empty so cache synchronization echoes never re-enter
        // the stream as independent snapshots.
        if (prev.match !== null) return prev;
        const next = applyMatchSnapshot(prev, initialMatch);
        if (next === prev) return prev;
        streamRef.current = next;
        return next;
      });
    }
  }, [matchId, initialMatch]);

  const applyExternalSnapshot = useCallback(
    (match: SerializedMatch, options?: ApplyMatchSnapshotOptions) => {
      setStream((prev) => {
        const next = applyMatchSnapshot(prev, match, options);
        if (next === prev) return prev;
        streamRef.current = next;
        return next;
      });
    },
    []
  );

  const getStreamState = useCallback(() => streamRef.current, []);

  const retryNow = useCallback(() => {
    setReconnectAttempt(0);
    setLastError(null);
    setConnectNonce((n) => n + 1);
  }, []);

  const retryHistoryRecovery = useCallback(() => {
    setRecoveryNonce((n) => n + 1);
  }, []);

  // Recover retained ball history via REST if a resync left a delivery gap upon reaching LIVE.
  useEffect(() => {
    if (!matchId || connectionStatus !== 'live') {
      return;
    }
    const current = streamRef.current;
    if (!needsHistoryRecovery(current)) {
      return;
    }

    const expectedResyncCount = current.resyncCount;
    const expectedRollbackEpoch = current.rollbackEpoch;
    const since = getReconnectSince(current);
    const controller = new AbortController();
    let cancelled = false;

    setStream((prev) => {
      const next = markHistoryRecovering(prev);
      streamRef.current = next;
      return next;
    });

    void fetchBallsRef
      .current(matchId, since, controller.signal)
      .then((data) => {
        if (cancelled || controller.signal.aborted || currentMatchIdRef.current !== matchId) {
          return;
        }
        setStream((prev) => {
          if (
            prev.resyncCount !== expectedResyncCount ||
            prev.rollbackEpoch !== expectedRollbackEpoch
          ) {
            return prev;
          }
          const next = applyRecoveredBalls(prev, data);
          streamRef.current = next;
          return next;
        });
      })
      .catch((err: unknown) => {
        if (cancelled || controller.signal.aborted || currentMatchIdRef.current !== matchId) {
          return;
        }
        const msg =
          err instanceof ApiError ? err.message : 'Unable to recover retained ball history.';
        setStream((prev) => {
          if (
            prev.resyncCount !== expectedResyncCount ||
            prev.rollbackEpoch !== expectedRollbackEpoch
          ) {
            return prev;
          }
          const next = applyHistoryRecoveryError(prev, msg);
          streamRef.current = next;
          return next;
        });
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [matchId, connectionStatus, stream.resyncCount, stream.rollbackEpoch, recoveryNonce]);

  useEffect(() => {
    if (!matchId) {
      setConnectionStatus('offline');
      return;
    }

    let disposed = false;
    let attempt = 0;
    let activeSocket: WebSocketLike | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    function clearTimers() {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    }

    function connect() {
      if (disposed) return;

      const since = getReconnectSince(streamRef.current);
      setConnectionStatus(attempt === 0 ? 'connecting' : 'reconnecting');

      let socket: WebSocketLike;
      try {
        socket = wsFactoryRef.current(buildUrlRef.current(matchId!, since));
      } catch {
        setLastError('Could not open live WebSocket connection.');
        scheduleReconnect();
        return;
      }

      activeSocket = socket;

      socket.onopen = () => {
        if (disposed || activeSocket !== socket) return;
        attempt = 0;
        setReconnectAttempt(0);
        setLastError(null);
        setConnectionStatus('replaying');
      };

      socket.onmessage = (event: MessageEvent) => {
        if (disposed || activeSocket !== socket) return;
        if (typeof event.data !== 'string') return;

        let parsed: ServerWsMessage;
        try {
          parsed = JSON.parse(event.data) as ServerWsMessage;
        } catch {
          return;
        }

        if (!parsed || typeof parsed.type !== 'string') return;

        if (parsed.type === 'chat') {
          const message = parsed;
          setLiveChat((prev) => [...prev, message].slice(-MAX_LIVE_CHAT));
          return;
        }

        setStream((prev) => {
          const next = applyWsMessage(prev, parsed);
          streamRef.current = next;
          return next;
        });

        if (parsed.type === 'resync') {
          setConnectionStatus('replaying');
        } else if (parsed.type === 'live') {
          setConnectionStatus('live');
        }
      };

      socket.onerror = () => {
        if (disposed || activeSocket !== socket) return;
        setLastError('Live connection interrupted. Retrying…');
      };

      socket.onclose = () => {
        if (disposed || activeSocket !== socket) return;
        activeSocket = null;
        scheduleReconnect();
      };
    }

    function scheduleReconnect() {
      if (disposed) return;
      clearTimers();
      const delay = BACKOFF_STEPS_MS[Math.min(attempt, BACKOFF_STEPS_MS.length - 1)];
      attempt += 1;
      setReconnectAttempt(attempt);
      setConnectionStatus('reconnecting');
      reconnectTimer = setTimeout(() => {
        if (!disposed) {
          connect();
        }
      }, delay);
    }

    connect();

    return () => {
      disposed = true;
      clearTimers();
      if (activeSocket) {
        const toClose = activeSocket;
        activeSocket = null;
        toClose.onopen = null;
        toClose.onmessage = null;
        toClose.onerror = null;
        toClose.onclose = null;
        toClose.close(1000, 'client unmount');
      }
    };
  }, [matchId, connectNonce]);

  return {
    stream,
    liveChat,
    connectionStatus,
    reconnectAttempt,
    lastError,
    retryNow,
    retryHistoryRecovery,
    applyExternalSnapshot,
    getStreamState,
  };
}
