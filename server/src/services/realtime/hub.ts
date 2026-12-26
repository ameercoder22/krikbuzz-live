import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { env } from '../../config/env.js';
import { Match, type IMatch } from '../../models/Match.js';
import { Ball, type IBall } from '../../models/Ball.js';
import { computeOpenPrediction } from '../scoring.js';

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  correct: number;
  total: number;
}

export const REPLAY_BATCH_SIZE = 50;
export const REPLAY_TIMEOUT_MS = 30_000;
export const MAX_REPLAY_BUFFER = 500;
export const MAX_LIVE_WS_BUFFER = 1024 * 1024; // 1 MB (live fan-out only)
const HEARTBEAT_INTERVAL_MS = 25_000;
const MAX_RESYNC_RETRIES = 3;
const MAX_HANDOFF_OVERFLOW_RETRIES = 2;

export type ResyncReason = 'pruned' | 'ahead' | 'gap' | 'overflow';

export type ServerWsMessage =
  | {
      type: 'ball';
      matchId: string;
      seq: number;
      cycle: number;
      innings: 1 | 2;
      over: number;
      ballInOver: number;
      batter: string;
      bowler: string;
      batterRuns: number;
      extraRuns: number;
      extraType: string;
      wicket: boolean;
      wicketKind: string | null;
      legal: boolean;
      commentary: string | null;
      timestamp: string;
    }
  | {
      type: 'resync';
      matchId: string;
      seq: number;
      match: ReturnType<typeof serializeMatch>;
      reason?: ResyncReason;
    }
  | {
      type: 'score';
      matchId: string;
      seq: number;
      match: ReturnType<typeof serializeMatch>;
    }
  | {
      type: 'leaderboard';
      matchId: string;
      cycle: number;
      entries: LeaderboardEntry[];
    }
  | {
      type: 'commentary';
      matchId: string;
      seq: number;
      commentary: string;
    }
  | {
      type: 'chat';
      matchId: string;
      id: string;
      userId: string;
      userName: string;
      text: string;
      createdAt: string;
    }
  | {
      type: 'live';
      matchId: string;
      seq: number;
      match: ReturnType<typeof serializeMatch>;
    };

export function serializeMatch(m: IMatch) {
  return {
    id: m._id,
    title: m.title,
    status: m.status,
    seq: m.seq,
    cycle: m.cycle,
    innings: m.innings,
    over: m.over,
    legalBallsInOver: m.legalBallsInOver,
    currentOverRuns: m.currentOverRuns,
    teamA: m.teamA,
    teamB: m.teamB,
    battingTeam: m.battingTeam,
    bowlingTeam: m.bowlingTeam,
    innings1: m.innings1,
    innings2: m.innings2,
    striker: m.striker,
    nonStriker: m.nonStriker,
    bowler: m.bowler,
    batterStats: m.batterStats,
    bowlerStats: m.bowlerStats,
    target: m.target,
    oldestRetainedSeq: m.oldestRetainedSeq,
    openPrediction: computeOpenPrediction(m, env.INNINGS_MAX_OVERS),
    updatedAt: m.updatedAt,
  };
}

export function serializeBall(b: IBall) {
  return {
    type: 'ball' as const,
    matchId: b.matchId,
    seq: b.seq,
    cycle: b.cycle,
    innings: b.innings,
    over: b.over,
    ballInOver: b.ballInOver,
    batter: b.batter,
    bowler: b.bowler,
    batterRuns: b.batterRuns,
    extraRuns: b.extraRuns,
    extraType: b.extraType,
    wicket: b.wicket,
    wicketKind: b.wicketKind,
    legal: b.legal,
    commentary: b.commentary,
    timestamp: b.timestamp instanceof Date ? b.timestamp.toISOString() : String(b.timestamp),
  };
}

class ReplayAbortedError extends Error {
  readonly reason: 'timeout' | 'closed';

  constructor(reason: 'timeout' | 'closed') {
    super(reason === 'timeout' ? 'Replay timeout' : 'WebSocket closed during replay');
    this.name = 'ReplayAbortedError';
    this.reason = reason;
  }
}

interface ReplayGuard {
  check(): void;
  isAborted(): boolean;
  getAbortReason(): 'timeout' | 'closed' | null;
  onAbort(cb: (reason: 'timeout' | 'closed') => void): () => void;
  race<T>(operation: PromiseLike<T>): Promise<T>;
  cleanup(): void;
}

function createReplayGuard(ws: WebSocket, timeoutMs: number): ReplayGuard {
  const deadline = Date.now() + timeoutMs;
  let abortReason: 'timeout' | 'closed' | null = null;
  let cleanedUp = false;
  const listeners = new Set<(reason: 'timeout' | 'closed') => void>();

  const triggerAbort = (reason: 'timeout' | 'closed') => {
    if (abortReason !== null || cleanedUp) return;
    abortReason = reason;
    clearTimeout(timer);
    ws.off('close', onClose);
    const snapshot = [...listeners];
    listeners.clear();
    for (const cb of snapshot) {
      cb(reason);
    }
  };

  const onClose = () => {
    triggerAbort('closed');
  };

  const timer = setTimeout(() => {
    triggerAbort('timeout');
  }, Math.max(0, timeoutMs));
  timer.unref?.();

  ws.once('close', onClose);

  const getAbortReason = (): 'timeout' | 'closed' | null => {
    if (abortReason !== null) return abortReason;
    if (ws.readyState !== WebSocket.OPEN) {
      triggerAbort('closed');
      return abortReason;
    }
    if (Date.now() > deadline) {
      triggerAbort('timeout');
      return abortReason;
    }
    return null;
  };

  const onAbort = (cb: (reason: 'timeout' | 'closed') => void): (() => void) => {
    const existing = getAbortReason();
    if (existing !== null) {
      cb(existing);
      return () => {};
    }
    if (cleanedUp) {
      return () => {};
    }
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  };

  return {
    check() {
      const reason = getAbortReason();
      if (reason !== null) {
        throw new ReplayAbortedError(reason);
      }
    },
    isAborted() {
      return getAbortReason() !== null;
    },
    getAbortReason,
    onAbort,
    race<T>(operation: PromiseLike<T>): Promise<T> {
      const existing = getAbortReason();
      if (existing !== null) {
        Promise.resolve(operation).catch(() => {});
        return Promise.reject(new ReplayAbortedError(existing));
      }

      return new Promise<T>((resolve, reject) => {
        let settled = false;
        const unsubscribe = onAbort((reason) => {
          if (settled) return;
          settled = true;
          reject(new ReplayAbortedError(reason));
        });

        Promise.resolve(operation).then(
          (value) => {
            if (settled) return;
            settled = true;
            unsubscribe();
            const reason = getAbortReason();
            if (reason !== null) {
              reject(new ReplayAbortedError(reason));
              return;
            }
            resolve(value);
          },
          (err) => {
            if (settled) return;
            settled = true;
            unsubscribe();
            const reason = getAbortReason();
            if (reason !== null) {
              reject(new ReplayAbortedError(reason));
              return;
            }
            reject(err);
          }
        );
      });
    },
    cleanup() {
      if (cleanedUp) return;
      cleanedUp = true;
      clearTimeout(timer);
      ws.off('close', onClose);
      listeners.clear();
    },
  };
}

function parseTimestampMs(ts: Date | string | null | undefined): number | null {
  if (ts instanceof Date) {
    const ms = ts.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof ts !== 'string' || ts.trim().length === 0) {
    return null;
  }
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
}

interface ClientState {
  ws: WebSocket;
  matchId: string;
  state: 'REPLAYING' | 'LIVE';
  buffer: ServerWsMessage[];
  bufferOverflowed: boolean;
  lastSentSeq: number;
  replayedBallHasCommentary: Map<number, boolean>;
  isAlive: boolean;
}

export interface ReplayOptions {
  batchSize?: number;
  replayTimeoutMs?: number;
  maxReplayBuffer?: number;
  maxLiveBuffer?: number;
  heartbeatIntervalMs?: number;
  maxResyncRetries?: number;
  maxHandoffOverflowRetries?: number;
  beforeReplayQuery?: () => Promise<void>;
  beforeFinalSnapshotQuery?: () => Promise<void>;
  onClientLive?: (matchId: string) => void;
}

export class MatchHub {
  private rooms = new Map<string, Set<ClientState>>();
  private lastBroadcastBallSeq = new Map<string, number>();
  private pendingBroadcastGap = new Set<string>();
  private wss: WebSocketServer | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly batchSize: number;
  private readonly replayTimeoutMs: number;
  private readonly maxReplayBuffer: number;
  private readonly maxLiveBuffer: number;
  private readonly heartbeatIntervalMs: number;
  private readonly maxResyncRetries: number;
  private readonly maxHandoffOverflowRetries: number;
  private readonly beforeReplayQuery?: () => Promise<void>;
  private readonly beforeFinalSnapshotQuery?: () => Promise<void>;
  private readonly onClientLive?: (matchId: string) => void;

  constructor(options: ReplayOptions = {}) {
    this.batchSize = options.batchSize ?? REPLAY_BATCH_SIZE;
    this.replayTimeoutMs = options.replayTimeoutMs ?? REPLAY_TIMEOUT_MS;
    this.maxReplayBuffer = options.maxReplayBuffer ?? MAX_REPLAY_BUFFER;
    this.maxLiveBuffer = options.maxLiveBuffer ?? MAX_LIVE_WS_BUFFER;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
    this.maxResyncRetries = options.maxResyncRetries ?? MAX_RESYNC_RETRIES;
    this.maxHandoffOverflowRetries =
      options.maxHandoffOverflowRetries ?? MAX_HANDOFF_OVERFLOW_RETRIES;
    this.beforeReplayQuery = options.beforeReplayQuery;
    this.beforeFinalSnapshotQuery = options.beforeFinalSnapshotQuery;
    this.onClientLive = options.onClientLive;
  }

  attach(server: HttpServer): WebSocketServer {
    const wss = new WebSocketServer({ noServer: true });
    this.wss = wss;

    server.on('upgrade', (request, socket, head) => {
      let url: URL;
      try {
        url = new URL(request.url ?? '/', 'http://localhost');
      } catch {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    });

    wss.on('connection', (ws, request) => {
      // Always attach an error handler synchronously before any async work
      ws.on('error', (err) => {
        console.error('WebSocket client error:', err.message);
      });
      void this.handleConnection(ws, request.url ?? '/ws');
    });

    this.heartbeatTimer = setInterval(() => {
      for (const room of this.rooms.values()) {
        for (const client of room) {
          if (!client.isAlive) {
            client.ws.terminate();
            room.delete(client);
            continue;
          }
          client.isAlive = false;
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.ping();
          }
        }
      }
    }, this.heartbeatIntervalMs);

    return wss;
  }

  close(code = 1001, reason = 'Server shutting down'): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.wss) {
      for (const client of this.wss.clients) {
        if (client.readyState === WebSocket.OPEN) {
          client.close(code, reason);
        } else {
          client.terminate();
        }
      }
      this.wss.close();
      this.wss = null;
    }
    this.rooms.clear();
  }

  closeMatchClients(
    matchId: string,
    code = 1001,
    reason = 'Simulator lease lost; reconnect'
  ): void {
    const room = this.rooms.get(matchId);
    if (!room) return;
    for (const client of room) {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.close(code, reason);
      } else {
        client.ws.terminate();
      }
    }
    if (this.rooms.get(matchId) === room) {
      this.rooms.delete(matchId);
    }
  }

  private removeClientFromRoom(
    matchId: string,
    room: Set<ClientState>,
    client: ClientState
  ): void {
    room.delete(client);
    if (room.size === 0 && this.rooms.get(matchId) === room) {
      this.rooms.delete(matchId);
    }
  }

  getConnectedCount(matchId: string): number {
    return this.rooms.get(matchId)?.size ?? 0;
  }

  getMatchClientStates(matchId: string): Array<{ state: 'REPLAYING' | 'LIVE'; buffered: number }> {
    const room = this.rooms.get(matchId);
    if (!room) return [];
    return [...room].map((c) => ({ state: c.state, buffered: c.buffer.length }));
  }

  getLastBroadcastSeq(matchId: string): number {
    return this.lastBroadcastBallSeq.get(matchId) ?? 0;
  }

  markBroadcastGap(matchId: string): void {
    this.pendingBroadcastGap.add(matchId);
  }

  hasBroadcastGap(matchId: string): boolean {
    return this.pendingBroadcastGap.has(matchId);
  }

  clearBroadcastGap(matchId: string): void {
    this.pendingBroadcastGap.delete(matchId);
  }

  broadcast(matchId: string, msg: ServerWsMessage): void {
    if (msg.type === 'ball') {
      const prev = this.lastBroadcastBallSeq.get(matchId) ?? 0;
      if (msg.seq > prev) {
        this.lastBroadcastBallSeq.set(matchId, msg.seq);
      }
    }

    const room = this.rooms.get(matchId);
    if (!room) return;

    for (const client of room) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        room.delete(client);
        continue;
      }

      if (client.state === 'REPLAYING') {
        if (client.buffer.length >= this.maxReplayBuffer) {
          client.bufferOverflowed = true;
        } else {
          client.buffer.push(msg);
        }
        continue;
      }

      // LIVE state
      if (msg.type === 'ball') {
        if (msg.seq <= client.lastSentSeq) {
          continue;
        }
        client.lastSentSeq = msg.seq;
      }

      // Slow-socket cutoff applies to LIVE fan-out only
      if (client.ws.bufferedAmount > this.maxLiveBuffer) {
        client.ws.close(1008, 'Slow client buffer exceeded');
        room.delete(client);
        continue;
      }

      client.ws.send(JSON.stringify(msg));
    }
  }

  private async handleConnection(ws: WebSocket, rawUrl: string): Promise<void> {
    let url: URL;
    try {
      url = new URL(rawUrl, 'http://localhost');
    } catch {
      ws.close(1008, 'Invalid WebSocket URL');
      return;
    }

    const matchId = url.searchParams.get('matchId')?.trim();
    const rawSince = url.searchParams.get('since');

    if (!matchId) {
      ws.close(1008, 'matchId is required');
      return;
    }

    const parsedSince = rawSince !== null ? Number(rawSince) : 0;
    const since = Number.isInteger(parsedSince) && parsedSince >= 0 ? parsedSince : 0;

    // Register socket immediately in REPLAYING state before any async DB calls
    const client: ClientState = {
      ws,
      matchId,
      state: 'REPLAYING',
      buffer: [],
      bufferOverflowed: false,
      lastSentSeq: since,
      replayedBallHasCommentary: new Map(),
      isAlive: true,
    };

    let room = this.rooms.get(matchId);
    if (!room) {
      room = new Set();
      this.rooms.set(matchId, room);
    }
    const ownedRoom = room;
    ownedRoom.add(client);

    const removeClientFromRoom = () => {
      this.removeClientFromRoom(matchId, ownedRoom, client);
    };

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('close', removeClientFromRoom);

    const guard = createReplayGuard(ws, this.replayTimeoutMs);

    try {
      guard.check();
      if (this.beforeReplayQuery) {
        await guard.race(this.beforeReplayQuery());
      }
      guard.check();

      const match = await guard.race(Match.findById(matchId).lean<IMatch>());
      guard.check();
      if (!match) {
        ws.close(1008, 'Match not found');
        removeClientFromRoom();
        return;
      }

      let cursorSeq = since;
      let targetSeq = match.seq;
      let latestMatchSnapshot: IMatch = match;
      let resyncRetries = 0;

      // History unavailable (too old) or client ahead of server
      if (since < match.oldestRetainedSeq - 1 || since > match.seq) {
        this.sendJson(ws, {
          type: 'resync',
          matchId,
          seq: match.seq,
          match: serializeMatch(match),
          reason: since > match.seq ? 'ahead' : 'pruned',
        });
        cursorSeq = match.oldestRetainedSeq - 1;
        client.lastSentSeq = cursorSeq;
      }

      // Batched replay of retained balls after cursorSeq, checking continuity on every batch
      while (!guard.isAborted() && ws.readyState === WebSocket.OPEN) {
        guard.check();

        const batch = await guard.race(
          Ball.find({ matchId, seq: { $gt: cursorSeq } })
            .sort({ seq: 1 })
            .limit(this.batchSize)
            .lean<IBall[]>()
        );
        guard.check();

        // Check continuity across every batch (including after resync)
        let hasGap = false;
        if (batch.length === 0) {
          if (cursorSeq < targetSeq) {
            hasGap = true;
          }
        } else {
          if (batch[0].seq > cursorSeq + 1) {
            hasGap = true;
          } else {
            for (let i = 1; i < batch.length; i++) {
              if (batch[i].seq !== batch[i - 1].seq + 1) {
                hasGap = true;
                break;
              }
            }
          }
        }

        if (hasGap) {
          guard.check();
          const freshMatch = await guard.race(Match.findById(matchId).lean<IMatch>());
          guard.check();
          if (resyncRetries < this.maxResyncRetries) {
            resyncRetries += 1;
            if (freshMatch && !guard.isAborted() && ws.readyState === WebSocket.OPEN) {
              latestMatchSnapshot = freshMatch;
              this.sendJson(ws, {
                type: 'resync',
                matchId,
                seq: freshMatch.seq,
                match: serializeMatch(freshMatch),
                reason: 'gap',
              });
              const nextStartSeq =
                batch.length > 0
                  ? Math.max(freshMatch.oldestRetainedSeq, batch[0].seq)
                  : Math.max(freshMatch.oldestRetainedSeq, freshMatch.seq + 1);
              cursorSeq = nextStartSeq - 1;
              client.lastSentSeq = Math.max(client.lastSentSeq, cursorSeq);
              targetSeq = freshMatch.seq;
              continue;
            }
          } else {
            // Resync retries exhausted while a gap persists: do not send the gapped batch.
            // Send one final resync snapshot, align lastSentSeq, then flush buffer and go LIVE.
            if (freshMatch && !guard.isAborted() && ws.readyState === WebSocket.OPEN) {
              latestMatchSnapshot = freshMatch;
              this.sendJson(ws, {
                type: 'resync',
                matchId,
                seq: freshMatch.seq,
                match: serializeMatch(freshMatch),
                reason: 'gap',
              });
              client.lastSentSeq = freshMatch.seq;
            }
            break;
          }
        }

        if (batch.length === 0) {
          break;
        }

        for (const ball of batch) {
          guard.check();
          if (ws.readyState !== WebSocket.OPEN) {
            removeClientFromRoom();
            return;
          }
          if (ball.seq <= client.lastSentSeq) continue;
          this.sendJson(ws, serializeBall(ball));
          client.lastSentSeq = ball.seq;
          cursorSeq = ball.seq;
          client.replayedBallHasCommentary.set(
            ball.seq,
            Boolean(ball.commentary && ball.commentary.trim().length > 0)
          );
        }

        if (batch.length < this.batchSize) {
          break;
        }

        // Yield between batches so slow healthy links can drain without live buffer cutoff
        await this.waitForReplayDrain(ws, guard);
      }

      guard.check();

      await this.flushBufferAndGoLive(client, latestMatchSnapshot, guard, removeClientFromRoom);
    } catch (err) {
      if (err instanceof ReplayAbortedError) {
        if (err.reason === 'timeout' && ws.readyState === WebSocket.OPEN) {
          ws.close(1011, 'Replay timeout');
        }
        removeClientFromRoom();
        return;
      }
      console.error('WS replay error:', err);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, 'Internal replay error');
      }
      removeClientFromRoom();
    } finally {
      guard.cleanup();
    }
  }

  private async waitForReplayDrain(ws: WebSocket, guard: ReplayGuard): Promise<void> {
    guard.check();
    if (ws.bufferedAmount < this.maxLiveBuffer) {
      await new Promise<void>((resolve, reject) => {
        const handle = setImmediate(() => {
          unsubscribe();
          const reason = guard.getAbortReason();
          if (reason !== null) {
            reject(new ReplayAbortedError(reason));
          } else {
            resolve();
          }
        });
        const unsubscribe = guard.onAbort((reason) => {
          clearImmediate(handle);
          reject(new ReplayAbortedError(reason));
        });
      });
      return;
    }

    while (ws.readyState === WebSocket.OPEN && ws.bufferedAmount >= this.maxLiveBuffer) {
      guard.check();
      await new Promise<void>((resolve, reject) => {
        const handle = setTimeout(() => {
          unsubscribe();
          const reason = guard.getAbortReason();
          if (reason !== null) {
            reject(new ReplayAbortedError(reason));
          } else {
            resolve();
          }
        }, 25);
        handle.unref?.();
        const unsubscribe = guard.onAbort((reason) => {
          clearTimeout(handle);
          reject(new ReplayAbortedError(reason));
        });
      });
    }
    guard.check();
  }

  /**
   * Synchronously drains client.buffer with zero awaits so no broadcast can interleave.
   * When minScoreSeq is provided, discards stale buffered score messages with seq <= minScoreSeq.
   * Returns whether any score update was flushed and the newest authoritative match snapshot sent.
   */
  private drainBufferSync(
    client: ClientState,
    minScoreSeq?: number
  ): { hadScoreUpdate: boolean; latestScoreMatch: ReturnType<typeof serializeMatch> | null } {
    const { ws } = client;
    const buffer = client.buffer;
    client.buffer = [];

    let lastLeaderboardIdx = -1;
    for (let i = 0; i < buffer.length; i++) {
      if (buffer[i].type === 'leaderboard') {
        lastLeaderboardIdx = i;
      }
    }

    let hadScoreUpdate = false;
    let latestScoreMatch: ReturnType<typeof serializeMatch> | null = null;

    for (let i = 0; i < buffer.length; i++) {
      if (ws.readyState !== WebSocket.OPEN) {
        return { hadScoreUpdate, latestScoreMatch };
      }
      const msg = buffer[i];

      if (msg.type === 'ball') {
        if (msg.seq > client.lastSentSeq) {
          this.sendJson(ws, msg);
          client.lastSentSeq = msg.seq;
        }
        continue;
      }

      if (msg.type === 'commentary') {
        if (client.replayedBallHasCommentary.get(msg.seq) === true) {
          continue;
        }
        client.replayedBallHasCommentary.set(msg.seq, true);
        this.sendJson(ws, msg);
        continue;
      }

      if (msg.type === 'score') {
        if (minScoreSeq !== undefined && msg.seq <= minScoreSeq) {
          continue;
        }
        this.sendJson(ws, msg);
        hadScoreUpdate = true;
        latestScoreMatch = latestScoreMatch
          ? this.pickNewerMatch(latestScoreMatch, msg.match)
          : msg.match;
        continue;
      }

      if (msg.type === 'leaderboard') {
        if (i === lastLeaderboardIdx) {
          this.sendJson(ws, msg);
        }
        continue;
      }

      if (msg.type === 'chat') {
        this.sendJson(ws, msg);
      }
    }

    return { hadScoreUpdate, latestScoreMatch };
  }

  private pickNewerMatch(
    current: ReturnType<typeof serializeMatch>,
    candidate: ReturnType<typeof serializeMatch> | null
  ): ReturnType<typeof serializeMatch> {
    if (!candidate) return current;
    if (candidate.cycle > current.cycle) return candidate;
    if (candidate.cycle < current.cycle) return current;
    if (candidate.seq > current.seq) return candidate;
    if (candidate.seq < current.seq) return current;
    const candidateMs = parseTimestampMs(candidate.updatedAt);
    const currentMs = parseTimestampMs(current.updatedAt);
    if (candidateMs !== null && currentMs !== null && candidateMs < currentMs) {
      return current;
    }
    return candidate;
  }

  /**
   * Ensures the authoritative snapshot emitted in 'live' is at least as current as every
   * ball already sent to the client (match.seq >= client.lastSentSeq), drains any buffered
   * messages synchronously right before emitting 'live', and transitions client.state to 'LIVE'
   * with zero awaits between the final drain and the state flip.
   */
  private async convergeAndGoLive(
    client: ClientState,
    initialMatch: ReturnType<typeof serializeMatch>,
    guard: ReplayGuard
  ): Promise<'live' | 'overflow' | 'lagged' | 'closed' | 'timeout'> {
    const { ws, matchId } = client;
    let finalMatch = initialMatch;

    for (let retry = 0; retry <= this.maxHandoffOverflowRetries; retry++) {
      const abort = guard.getAbortReason();
      if (abort !== null) {
        return abort;
      }

      if (client.bufferOverflowed) {
        return 'overflow';
      }

      if (client.buffer.length > 0) {
        const drain = this.drainBufferSync(client, finalMatch.seq);
        finalMatch = this.pickNewerMatch(finalMatch, drain.latestScoreMatch);
        const postDrainAbort = guard.getAbortReason();
        if (postDrainAbort !== null) {
          return postDrainAbort;
        }
      }

      if (finalMatch.seq >= client.lastSentSeq) {
        this.sendJson(ws, {
          type: 'live',
          matchId,
          seq: finalMatch.seq,
          match: finalMatch,
        });
        client.state = 'LIVE';
        this.onClientLive?.(matchId);
        return 'live';
      }

      if (retry === this.maxHandoffOverflowRetries) {
        return 'lagged';
      }

      if (this.beforeFinalSnapshotQuery) {
        await guard.race(this.beforeFinalSnapshotQuery());
      }
      const postHookAbort = guard.getAbortReason();
      if (postHookAbort !== null) {
        return postHookAbort;
      }

      // Attach directly to the query thenable (no extra Promise.race microtask hop) so the
      // buffer drain + live emission + LIVE state flip execute in microtask 1 on settlement,
      // while aborting immediately on timeout or socket close without waiting for a stalled query.
      const stepOutcome = await new Promise<'live' | 'overflow' | 'lagged' | 'closed' | 'timeout' | 'continue'>(
        (resolve, reject) => {
          let settled = false;
          let unsubscribe = () => {};

          const settleResolve = (
            value: 'live' | 'overflow' | 'lagged' | 'closed' | 'timeout' | 'continue'
          ) => {
            if (settled) return;
            settled = true;
            unsubscribe();
            resolve(value);
          };

          const settleReject = (err: unknown) => {
            if (settled) return;
            settled = true;
            unsubscribe();
            reject(err);
          };

          unsubscribe = guard.onAbort((reason) => {
            settleResolve(reason);
          });

          if (settled) {
            return;
          }

          let query: PromiseLike<IMatch | null>;
          try {
            query = Match.findById(matchId).lean<IMatch>();
          } catch (err) {
            settleReject(err);
            return;
          }

          query.then(
            (freshDoc) => {
              if (settled) return;
              unsubscribe();

              try {
                const settleAbort = guard.getAbortReason();
                if (settleAbort !== null) {
                  settleResolve(settleAbort);
                  return;
                }

                if (client.bufferOverflowed) {
                  settleResolve('overflow');
                  return;
                }

                if (freshDoc) {
                  finalMatch = this.pickNewerMatch(finalMatch, serializeMatch(freshDoc));
                }

                if (client.buffer.length > 0) {
                  const drain = this.drainBufferSync(client, finalMatch.seq);
                  finalMatch = this.pickNewerMatch(finalMatch, drain.latestScoreMatch);
                  const postDrainAbort = guard.getAbortReason();
                  if (postDrainAbort !== null) {
                    settleResolve(postDrainAbort);
                    return;
                  }
                }

                if (finalMatch.seq >= client.lastSentSeq) {
                  this.sendJson(ws, {
                    type: 'live',
                    matchId,
                    seq: finalMatch.seq,
                    match: finalMatch,
                  });
                  client.state = 'LIVE';
                  this.onClientLive?.(matchId);
                  settleResolve('live');
                  return;
                }

                if (retry + 1 === this.maxHandoffOverflowRetries) {
                  settleResolve('lagged');
                  return;
                }

                settleResolve('continue');
              } catch (err) {
                settleReject(err);
              }
            },
            (err) => {
              if (settled) return;
              unsubscribe();

              try {
                const settleAbort = guard.getAbortReason();
                if (settleAbort !== null) {
                  settleResolve(settleAbort);
                  return;
                }
              } catch (abortErr) {
                settleReject(abortErr);
                return;
              }

              settleReject(err);
            }
          );
        }
      );

      if (stepOutcome !== 'continue') {
        return stepOutcome;
      }
    }

    return 'lagged';
  }

  private async flushBufferAndGoLive(
    client: ClientState,
    latestMatchSnapshot: IMatch,
    guard: ReplayGuard,
    removeClientFromRoom: () => void
  ): Promise<void> {
    const { ws, matchId } = client;
    const baseSnapshot = serializeMatch(latestMatchSnapshot);

    // Normal branch first if buffer did not overflow during DB replay
    if (!client.bufferOverflowed) {
      const drain1 = this.drainBufferSync(client);
      const needsFreshSnapshot =
        drain1.hadScoreUpdate || client.lastSentSeq > latestMatchSnapshot.seq;

      if (!needsFreshSnapshot) {
        const finalMatch = this.pickNewerMatch(baseSnapshot, drain1.latestScoreMatch);
        guard.check();
        this.sendJson(ws, {
          type: 'live',
          matchId,
          seq: finalMatch.seq,
          match: finalMatch,
        });
        client.state = 'LIVE';
        this.onClientLive?.(matchId);
        return;
      }

      guard.check();

      if (this.beforeFinalSnapshotQuery) {
        await guard.race(this.beforeFinalSnapshotQuery());
      }
      guard.check();
      const freshMatch = await guard.race(Match.findById(matchId).lean<IMatch>());
      guard.check();

      // If buffer overflowed during the final snapshot read, do NOT go LIVE with a silent gap;
      // fall through into the bounded resync-handoff loop below.
      if (!client.bufferOverflowed) {
        const freshSerialized = freshMatch ? serializeMatch(freshMatch) : null;
        if (drain1.hadScoreUpdate && freshSerialized && !guard.isAborted() && ws.readyState === WebSocket.OPEN) {
          this.sendJson(ws, {
            type: 'score',
            matchId,
            seq: freshSerialized.seq,
            match: freshSerialized,
          });
        }
        const drain2 = this.drainBufferSync(client, freshSerialized?.seq);
        const candidate = this.pickNewerMatch(
          this.pickNewerMatch(baseSnapshot, freshSerialized),
          drain2.latestScoreMatch
        );

        const handoff = await this.convergeAndGoLive(client, candidate, guard);
        if (handoff === 'timeout') {
          throw new ReplayAbortedError('timeout');
        }
        if (handoff === 'closed' || handoff === 'live') return;
        if (handoff === 'lagged') {
          if (ws.readyState === WebSocket.OPEN) {
            ws.close(1013, 'Replay snapshot lagged; reconnect with since');
          }
          removeClientFromRoom();
          return;
        }
        // handoff === 'overflow': fall through into bounded overflow loop
      }
    }

    // Overflow handoff loop: retry resync snapshot up to maxHandoffOverflowRetries;
    // if buffer still overflows or snapshot lags behind sent balls, close with 1013.
    let lagged = false;
    for (let attempt = 0; attempt <= this.maxHandoffOverflowRetries; attempt++) {
      guard.check();

      client.buffer = [];
      client.bufferOverflowed = false;

      if (this.beforeFinalSnapshotQuery) {
        await guard.race(this.beforeFinalSnapshotQuery());
      }
      guard.check();
      const freshMatch = await guard.race(Match.findById(matchId).lean<IMatch>());
      guard.check();

      if (client.bufferOverflowed) {
        continue;
      }

      const freshSerialized = freshMatch ? serializeMatch(freshMatch) : null;
      if (freshSerialized) {
        this.sendJson(ws, {
          type: 'resync',
          matchId,
          seq: freshSerialized.seq,
          match: freshSerialized,
          reason: 'overflow',
        });
        client.lastSentSeq = freshSerialized.seq;
      }

      const drain = this.drainBufferSync(client, freshSerialized?.seq);
      const candidate = this.pickNewerMatch(
        freshSerialized ?? baseSnapshot,
        drain.latestScoreMatch
      );

      const handoff = await this.convergeAndGoLive(client, candidate, guard);
      if (handoff === 'timeout') {
        throw new ReplayAbortedError('timeout');
      }
      if (handoff === 'closed' || handoff === 'live') return;
      if (handoff === 'overflow') {
        continue;
      }
      if (handoff === 'lagged') {
        lagged = true;
        break;
      }
    }

    // Still overflowing or snapshot lagged after max retries: close cleanly so client reconnects with since=
    if (ws.readyState === WebSocket.OPEN) {
      ws.close(
        1013,
        lagged
          ? 'Replay snapshot lagged; reconnect with since'
          : 'Replay buffer overflow; reconnect with since'
      );
    }
    removeClientFromRoom();
  }

  private sendJson(ws: WebSocket, payload: ServerWsMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }
}

export const matchHub = new MatchHub();
