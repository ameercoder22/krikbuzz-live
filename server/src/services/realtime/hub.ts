import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { Match, type IMatch } from '../../models/Match.js';
import { Ball, type IBall } from '../../models/Ball.js';

export const REPLAY_BATCH_SIZE = 50;
export const REPLAY_TIMEOUT_MS = 30_000;
export const MAX_REPLAY_BUFFER = 500;
export const MAX_LIVE_WS_BUFFER = 1024 * 1024; // 1 MB (live fan-out only)
const HEARTBEAT_INTERVAL_MS = 25_000;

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
  beforeReplayQuery?: () => Promise<void>;
}

export class MatchHub {
  private rooms = new Map<string, Set<ClientState>>();
  private wss: WebSocketServer | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly batchSize: number;
  private readonly replayTimeoutMs: number;
  private readonly maxReplayBuffer: number;
  private readonly maxLiveBuffer: number;
  private readonly heartbeatIntervalMs: number;
  private readonly beforeReplayQuery?: () => Promise<void>;

  constructor(options: ReplayOptions = {}) {
    this.batchSize = options.batchSize ?? REPLAY_BATCH_SIZE;
    this.replayTimeoutMs = options.replayTimeoutMs ?? REPLAY_TIMEOUT_MS;
    this.maxReplayBuffer = options.maxReplayBuffer ?? MAX_REPLAY_BUFFER;
    this.maxLiveBuffer = options.maxLiveBuffer ?? MAX_LIVE_WS_BUFFER;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
    this.beforeReplayQuery = options.beforeReplayQuery;
  }

  attach(server: HttpServer): WebSocketServer {
    const wss = new WebSocketServer({ noServer: true });
    this.wss = wss;

    server.on('upgrade', (request, socket, head) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    });

    wss.on('connection', (ws, request) => {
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

  getConnectedCount(matchId: string): number {
    return this.rooms.get(matchId)?.size ?? 0;
  }

  broadcast(matchId: string, msg: ServerWsMessage): void {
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
    const url = new URL(rawUrl, 'http://localhost');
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

      // Batched replay of retained balls after cursorSeq
      let isFirstBatch = true;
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

        // Gap safety net: concurrent prune deleted balls between Match read and Ball query
        if (isFirstBatch) {
          isFirstBatch = false;
          const hasGap =
            (batch.length > 0 && batch[0].seq > cursorSeq + 1) ||
            (batch.length === 0 && match.seq > cursorSeq);

          if (hasGap) {
            const freshMatch = await Match.findById(matchId).lean<IMatch>();
            if (freshMatch && ws.readyState === WebSocket.OPEN) {
              this.sendJson(ws, {
                type: 'resync',
                matchId,
                seq: freshMatch.seq,
                match: serializeMatch(freshMatch),
              });
              cursorSeq = freshMatch.oldestRetainedSeq - 1;
              client.lastSentSeq = cursorSeq;
              continue;
            }
          }
        }

        if (batch.length === 0) {
          break;
        }

        for (const ball of batch) {
          if (ws.readyState !== WebSocket.OPEN) return;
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

      await this.flushBufferAndGoLive(client);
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

  private async flushBufferAndGoLive(client: ClientState): Promise<void> {
    const { ws, matchId } = client;

    if (client.bufferOverflowed) {
      client.buffer = [];
      client.bufferOverflowed = false;
      const freshMatch = await Match.findById(matchId).lean<IMatch>();
      if (freshMatch && ws.readyState === WebSocket.OPEN) {
        this.sendJson(ws, {
          type: 'resync',
          matchId,
          seq: freshMatch.seq,
          match: serializeMatch(freshMatch),
        });
        client.lastSentSeq = freshMatch.seq;
      }
      client.state = 'LIVE';
      return;
    }

    // Synchronous flush of buffered messages (no awaits during loop)
    const buffer = client.buffer;
    client.buffer = [];

    let lastLeaderboardIdx = -1;
    for (let i = 0; i < buffer.length; i++) {
      if (buffer[i].type === 'leaderboard') {
        lastLeaderboardIdx = i;
      }
    }

    let hadScoreUpdate = false;

    for (let i = 0; i < buffer.length; i++) {
      if (ws.readyState !== WebSocket.OPEN) return;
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
        this.sendJson(ws, msg);
        hadScoreUpdate = true;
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

    // Send one fresh score snapshot after flush if any score update was buffered
    if (hadScoreUpdate && ws.readyState === WebSocket.OPEN) {
      const freshMatch = await Match.findById(matchId).lean<IMatch>();
      if (freshMatch && ws.readyState === WebSocket.OPEN) {
        this.sendJson(ws, {
          type: 'score',
          matchId,
          seq: freshMatch.seq,
          match: serializeMatch(freshMatch),
        });
      }
    }

    client.state = 'LIVE';
  }

  private sendJson(ws: WebSocket, payload: ServerWsMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }
}

export const matchHub = new MatchHub();
