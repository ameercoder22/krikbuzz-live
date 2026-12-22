import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyMatchSnapshot,
  applyWsMessage,
  createInitialMatchStreamState,
  getReconnectSince,
  type MatchStreamState,
} from '../lib/matchStream';
import type { SerializedMatch, ServerWsMessage } from '../types/api';

export type ConnectionStatus = 'connecting' | 'replaying' | 'live' | 'reconnecting' | 'offline';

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
}

export interface UseMatchSocketResult {
  stream: MatchStreamState;
  connectionStatus: ConnectionStatus;
  reconnectAttempt: number;
  lastError: string | null;
  retryNow: () => void;
  applyExternalSnapshot: (match: SerializedMatch) => void;
}

export function useMatchSocket({
  matchId,
  initialMatch = null,
  wsFactory = defaultWsFactory,
  buildUrl = defaultBuildWsUrl,
}: UseMatchSocketOptions): UseMatchSocketResult {
  const [stream, setStream] = useState<MatchStreamState>(() =>
    createInitialMatchStreamState(initialMatch)
  );
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>(
    matchId ? 'connecting' : 'offline'
  );
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [lastError, setLastError] = useState<string | null>(null);
  const [connectNonce, setConnectNonce] = useState(0);

  const streamRef = useRef<MatchStreamState>(stream);
  streamRef.current = stream;

  const wsFactoryRef = useRef(wsFactory);
  wsFactoryRef.current = wsFactory;
  const buildUrlRef = useRef(buildUrl);
  buildUrlRef.current = buildUrl;

  const currentMatchIdRef = useRef<string | null>(matchId);

  // Reset stream when switching to a different matchId
  useEffect(() => {
    if (currentMatchIdRef.current !== matchId) {
      currentMatchIdRef.current = matchId;
      const fresh = createInitialMatchStreamState(initialMatch);
      streamRef.current = fresh;
      setStream(fresh);
      setReconnectAttempt(0);
      setLastError(null);
    } else if (initialMatch) {
      setStream((prev) => {
        const next = applyMatchSnapshot(prev, initialMatch);
        if (next === prev) return prev;
        streamRef.current = next;
        return next;
      });
    }
  }, [matchId, initialMatch]);

  const applyExternalSnapshot = useCallback((match: SerializedMatch) => {
    setStream((prev) => {
      const next = applyMatchSnapshot(prev, match);
      streamRef.current = next;
      return next;
    });
  }, []);

  const retryNow = useCallback(() => {
    setReconnectAttempt(0);
    setLastError(null);
    setConnectNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!matchId) {
      setConnectionStatus('offline');
      return;
    }

    let disposed = false;
    let attempt = 0;
    let activeSocket: WebSocketLike | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let livePromoteTimer: ReturnType<typeof setTimeout> | null = null;

    function clearTimers() {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (livePromoteTimer !== null) {
        clearTimeout(livePromoteTimer);
        livePromoteTimer = null;
      }
    }

    function scheduleLivePromote() {
      if (livePromoteTimer !== null) {
        clearTimeout(livePromoteTimer);
      }
      // After open and brief burst of replayed messages settles, mark connection LIVE.
      livePromoteTimer = setTimeout(() => {
        if (!disposed) {
          setConnectionStatus('live');
        }
      }, 150);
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
        scheduleLivePromote();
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

        setStream((prev) => {
          const next = applyWsMessage(prev, parsed);
          streamRef.current = next;
          return next;
        });

        if (parsed.type === 'resync') {
          setConnectionStatus('replaying');
          scheduleLivePromote();
        } else if (parsed.type === 'score' || parsed.type === 'ball') {
          setConnectionStatus('live');
          if (livePromoteTimer !== null) {
            clearTimeout(livePromoteTimer);
            livePromoteTimer = null;
          }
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
    connectionStatus,
    reconnectAttempt,
    lastError,
    retryNow,
    applyExternalSnapshot,
  };
}
