import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { Match, type IMatch } from '../../models/Match.js';
import { Ball, type IBall } from '../../models/Ball.js';

export const REPLAY_BATCH_SIZE = 50;
export const REPLAY_TIMEOUT_MS = 30_000;
export const MAX_REPLAY_BUFFER = 500;
export const MAX_LIVE_WS_BUFFER = 1024 * 1024; // 1 MB (live fan-out only)
const HEARTBEAT_INTERVAL_MS = 25_000;
const MAX_RESYNC_RETRIES = 3;
const MAX_HANDOFF_OVERFLOW_RETRIES = 2;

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
      entries: Array<{ userId: string; name: string; points: number }>;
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
    this.rooms.delete(matchId);
  }

  getConnectedCount(matchId: string): number {
    return this.rooms.get(matchId)?.size ?? 0;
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
    room.add(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('close', () => {
      room?.delete(client);
      if (room && room.size === 0) {
        this.rooms.delete(matchId);
      }
    });

    try {
      if (this.beforeReplayQuery) {
        await this.beforeReplayQuery();
      }

      const match = await Match.findById(matchId).lean<IMatch>();
      if (!match) {
        ws.close(1008, 'Match not found');
        room.delete(client);
        return;
      }

      if (ws.readyState !== WebSocket.OPEN) {
        return;
      }

      const deadline = Date.now() + this.replayTimeoutMs;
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
        });
        cursorSeq = match.oldestRetainedSeq - 1;
        client.lastSentSeq = cursorSeq;
      }

      // Batched replay of retained balls after cursorSeq, checking continuity on every batch
      while (ws.readyState === WebSocket.OPEN) {
        if (Date.now() > deadline) {
          ws.close(1011, 'Replay timeout');
          room.delete(client);
          return;
        }

        const batch = await Ball.find({ matchId, seq: { $gt: cursorSeq } })
          .sort({ seq: 1 })
          .limit(this.batchSize)
          .lean<IBall[]>();

        if (ws.readyState !== WebSocket.OPEN) {
          return;
        }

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
          const freshMatch = await Match.findById(matchId).lean<IMatch>();
          if (resyncRetries < this.maxResyncRetries) {
            resyncRetries += 1;
            if (freshMatch && ws.readyState === WebSocket.OPEN) {
              latestMatchSnapshot = freshMatch;
              this.sendJson(ws, {
                type: 'resync',
                matchId,
                seq: freshMatch.seq,
                match: serializeMatch(freshMatch),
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
            if (freshMatch && ws.readyState === WebSocket.OPEN) {
              latestMatchSnapshot = freshMatch;
              this.sendJson(ws, {
                type: 'resync',
                matchId,
                seq: freshMatch.seq,
                match: serializeMatch(freshMatch),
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
          if (ws.readyState !== WebSocket.OPEN) return;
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
        await this.waitForReplayDrain(ws, deadline);
      }

      if (ws.readyState !== WebSocket.OPEN) {
        return;
      }

      await this.flushBufferAndGoLive(client, latestMatchSnapshot);
    } catch (err) {
      console.error('WS replay error:', err);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, 'Internal replay error');
      }
      room.delete(client);
    }
  }

  private async waitForReplayDrain(ws: WebSocket, deadline: number): Promise<void> {
    if (ws.bufferedAmount < this.maxLiveBuffer) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      return;
    }

    while (ws.readyState === WebSocket.OPEN && ws.bufferedAmount >= this.maxLiveBuffer) {
      if (Date.now() > deadline) {
        throw new Error('Replay drain timeout');
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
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
        if (
          !latestScoreMatch ||
          msg.match.cycle > latestScoreMatch.cycle ||
          (msg.match.cycle === latestScoreMatch.cycle && msg.match.seq >= latestScoreMatch.seq)
        ) {
          latestScoreMatch = msg.match;
        }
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
    if (candidate.cycle === current.cycle && candidate.seq >= current.seq) return candidate;
    return current;
  }

  /**
   * Ensures the authoritative snapshot emitted in 'live' is at least as current as every
   * ball already sent to the client (match.seq >= client.lastSentSeq), within a bounded
   * retry budget so replay never loops unboundedly or emits a stale snapshot under a newer seq.
   */
  private async convergeFinalSnapshot(
    client: ClientState,
    initialMatch: ReturnType<typeof serializeMatch>
  ): Promise<
    | { status: 'ready'; finalMatch: ReturnType<typeof serializeMatch> }
    | { status: 'overflow' }
    | { status: 'lagged' }
    | { status: 'closed' }
  > {
    const { ws, matchId } = client;
    let finalMatch = initialMatch;

    for (
      let retry = 0;
      retry < this.maxHandoffOverflowRetries && finalMatch.seq < client.lastSentSeq;
      retry++
    ) {
      if (ws.readyState !== WebSocket.OPEN) {
        return { status: 'closed' };
      }

      if (this.beforeFinalSnapshotQuery) {
        await this.beforeFinalSnapshotQuery();
      }
      const freshDoc = await Match.findById(matchId).lean<IMatch>();
      if (ws.readyState !== WebSocket.OPEN) {
        return { status: 'closed' };
      }

      if (client.bufferOverflowed) {
        return { status: 'overflow' };
      }

      if (freshDoc) {
        finalMatch = this.pickNewerMatch(finalMatch, serializeMatch(freshDoc));
      }

      const drain = this.drainBufferSync(client, finalMatch.seq);
      finalMatch = this.pickNewerMatch(finalMatch, drain.latestScoreMatch);
    }

    if (finalMatch.seq >= client.lastSentSeq) {
      return { status: 'ready', finalMatch };
    }

    return { status: 'lagged' };
  }

  private async flushBufferAndGoLive(
    client: ClientState,
    latestMatchSnapshot: IMatch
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
        if (ws.readyState !== WebSocket.OPEN) return;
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

      if (ws.readyState !== WebSocket.OPEN) return;

      if (this.beforeFinalSnapshotQuery) {
        await this.beforeFinalSnapshotQuery();
      }
      const freshMatch = await Match.findById(matchId).lean<IMatch>();
      if (ws.readyState !== WebSocket.OPEN) return;

      // If buffer overflowed during the final snapshot read, do NOT go LIVE with a silent gap;
      // fall through into the bounded resync-handoff loop below.
      if (!client.bufferOverflowed) {
        const freshSerialized = freshMatch ? serializeMatch(freshMatch) : null;
        if (drain1.hadScoreUpdate && freshSerialized && ws.readyState === WebSocket.OPEN) {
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

        const converged = await this.convergeFinalSnapshot(client, candidate);
        if (converged.status === 'closed') return;
        if (converged.status === 'ready') {
          if (ws.readyState !== WebSocket.OPEN) return;
          this.sendJson(ws, {
            type: 'live',
            matchId,
            seq: converged.finalMatch.seq,
            match: converged.finalMatch,
          });
          client.state = 'LIVE';
          this.onClientLive?.(matchId);
          return;
        }
        if (converged.status === 'lagged') {
          if (ws.readyState === WebSocket.OPEN) {
            ws.close(1013, 'Replay snapshot lagged; reconnect with since');
          }
          this.rooms.get(matchId)?.delete(client);
          return;
        }
        // converged.status === 'overflow': fall through into bounded overflow loop
      }
    }

    // Overflow handoff loop: retry resync snapshot up to maxHandoffOverflowRetries;
    // if buffer still overflows or snapshot lags behind sent balls, close with 1013.
    let lagged = false;
    for (let attempt = 0; attempt <= this.maxHandoffOverflowRetries; attempt++) {
      if (ws.readyState !== WebSocket.OPEN) return;

      client.buffer = [];
      client.bufferOverflowed = false;

      if (this.beforeFinalSnapshotQuery) {
        await this.beforeFinalSnapshotQuery();
      }
      const freshMatch = await Match.findById(matchId).lean<IMatch>();
      if (ws.readyState !== WebSocket.OPEN) return;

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
        });
        client.lastSentSeq = freshSerialized.seq;
      }

      const drain = this.drainBufferSync(client, freshSerialized?.seq);
      const candidate = this.pickNewerMatch(
        freshSerialized ?? baseSnapshot,
        drain.latestScoreMatch
      );

      const converged = await this.convergeFinalSnapshot(client, candidate);
      if (converged.status === 'closed') return;
      if (converged.status === 'overflow') {
        continue;
      }
      if (converged.status === 'lagged') {
        lagged = true;
        break;
      }

      if (ws.readyState !== WebSocket.OPEN) return;
      this.sendJson(ws, {
        type: 'live',
        matchId,
        seq: converged.finalMatch.seq,
        match: converged.finalMatch,
      });
      client.state = 'LIVE';
      this.onClientLive?.(matchId);
      return;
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
    this.rooms.get(matchId)?.delete(client);
  }

  private sendJson(ws: WebSocket, payload: ServerWsMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }
}

export const matchHub = new MatchHub();
