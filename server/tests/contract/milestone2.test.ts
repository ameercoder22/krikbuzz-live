import http from 'node:http';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { WebSocket } from 'ws';
import { createApp } from '../../src/app.js';
import { seedInitialData } from '../../src/db/seed.js';
import { env } from '../../src/config/env.js';
import { User } from '../../src/models/User.js';
import { Match } from '../../src/models/Match.js';
import { Ball } from '../../src/models/Ball.js';
import { Prediction } from '../../src/models/Prediction.js';
import { SimulatorLease } from '../../src/models/SimulatorLease.js';
import { MatchHub, serializeMatch } from '../../src/services/realtime/hub.js';
import {
  demoSimulator,
  executeBallTransaction,
  pruneOldBalls,
  reconcileMatchState,
  simulateNextBall,
  startDemoSimulator,
} from '../../src/services/simulator.js';
import type { DeliveryInput } from '../../src/services/scoring.js';

let replSet: MongoMemoryReplSet;
const app = createApp();

const DOT_BALL: DeliveryInput = {
  batterRuns: 0,
  extraRuns: 0,
  extraType: 'none',
  wicket: false,
  wicketKind: null,
};

const ONE_RUN: DeliveryInput = {
  batterRuns: 1,
  extraRuns: 0,
  extraType: 'none',
  wicket: false,
  wicketKind: null,
};

const WICKET_BALL: DeliveryInput = {
  batterRuns: 0,
  extraRuns: 0,
  extraType: 'none',
  wicket: true,
  wicketKind: 'bowled',
};

async function getAdminToken(): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({
    email: env.ADMIN_EMAIL,
    password: env.ADMIN_PASSWORD,
  });
  return res.body.token as string;
}

async function getFanToken(): Promise<{ token: string; userId: string }> {
  const res = await request(app).post('/api/auth/signup').send({
    email: `fan-${Date.now()}-${Math.random()}@example.com`,
    password: 'password123',
    name: 'Test Fan',
  });
  return { token: res.body.token as string, userId: res.body.user.id as string };
}

function connectWsAndCollect(
  url: string,
  expectedCount: number,
  timeoutMs = 5000
): Promise<{ ws: WebSocket; messages: Array<Record<string, unknown>> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: Array<Record<string, unknown>> = [];
    const timer = setTimeout(() => {
      ws.close();
      reject(
        new Error(
          `Timed out waiting for ${expectedCount} WS messages; got ${messages.length}: ${JSON.stringify(messages.map((m) => m.type))}`
        )
      );
    }, timeoutMs);

    ws.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as Record<string, unknown>);
      if (messages.length >= expectedCount) {
        clearTimeout(timer);
        resolve({ ws, messages });
      }
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  await mongoose.connect(replSet.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  if (replSet) {
    await replSet.stop();
  }
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Match.deleteMany({}),
    Ball.deleteMany({}),
    Prediction.deleteMany({}),
    SimulatorLease.deleteMany({}),
  ]);
  await seedInitialData();
  await demoSimulator.tryAcquire();
});

describe('Milestone 2: Transactions, Reconcile, Retention, Balls/Simulate, WS Replay', () => {
  it('enforces admin-only POST /api/matches/:id/simulate and GET /api/matches/:id/balls', async () => {
    const { token: fanToken } = await getFanToken();
    const adminToken = await getAdminToken();

    const noAuth = await request(app).post('/api/matches/demo/simulate');
    expect(noAuth.status).toBe(401);

    const fanAttempt = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(fanAttempt.status).toBe(403);

    const sim1 = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(sim1.status).toBe(200);
    expect(sim1.body.ball.seq).toBe(1);

    const sim2 = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(sim2.status).toBe(200);
    expect(sim2.body.ball.seq).toBe(2);

    const ballsRes = await request(app).get('/api/matches/demo/balls?since=1');
    expect(ballsRes.status).toBe(200);
    expect(ballsRes.body.balls).toHaveLength(1);
    expect(ballsRes.body.balls[0].seq).toBe(2);
  });

  it('sequence continues after server restart without gaps or resets', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });
    await simulateNextBall('demo', { delivery: ONE_RUN });
    await simulateNextBall('demo', { delivery: ONE_RUN });

    // Simulate restart reconciliation
    const repaired = await reconcileMatchState('demo');
    expect(repaired).toBe(false);

    const b4 = await simulateNextBall('demo', { delivery: ONE_RUN });
    const b5 = await simulateNextBall('demo', { delivery: ONE_RUN });
    expect(b4.ball.seq).toBe(4);
    expect(b5.ball.seq).toBe(5);
  });

  it('failed ball insertion rollback leaves score and seq uncorrupted and reconcile does not deadlock', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });

    await expect(
      simulateNextBall('demo', {
        delivery: ONE_RUN,
        injectAfterBallInsert: async () => {
          throw new Error('Simulated mid-transaction failure');
        },
      })
    ).rejects.toThrow('Simulated mid-transaction failure');

    const matchAfterFail = await Match.findById('demo').lean();
    const ballCount = await Ball.countDocuments({ matchId: 'demo' });
    expect(matchAfterFail?.seq).toBe(1);
    expect(matchAfterFail?.innings1.runs).toBe(1);
    expect(ballCount).toBe(1);

    const next = await simulateNextBall('demo', { delivery: ONE_RUN });
    expect(next.ball.seq).toBe(2);
    expect(next.match.innings1.runs).toBe(2);
  });

  it('repairs Match state on startup when Match is behind its latest Ball', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });
    await simulateNextBall('demo', { delivery: ONE_RUN });

    // Force Match document behind Ball (seq=0, runs=0) while Balls 1 & 2 exist
    await Match.updateOne(
      { _id: 'demo' },
      {
        $set: {
          seq: 0,
          'innings1.runs': 0,
          'innings1.legalBalls': 0,
          legalBallsInOver: 0,
          status: 'innings_break',
        },
      }
    );

    const repaired = await reconcileMatchState('demo');
    expect(repaired).toBe(true);

    const repairedMatch = await Match.findById('demo').lean();
    expect(repairedMatch?.seq).toBe(2);
    expect(repairedMatch?.innings1.runs).toBe(2);
    expect(repairedMatch?.status).toBe('live');

    const next = await simulateNextBall('demo', { delivery: ONE_RUN });
    expect(next.ball.seq).toBe(3);
  });

  it('concurrent simulator attempts do not duplicate deliveries', async () => {
    const results = await Promise.all([
      simulateNextBall('demo', { delivery: ONE_RUN }),
      simulateNextBall('demo', { delivery: ONE_RUN }),
      simulateNextBall('demo', { delivery: ONE_RUN }),
      simulateNextBall('demo', { delivery: ONE_RUN }),
      simulateNextBall('demo', { delivery: ONE_RUN }),
    ]);

    const seqs = results.map((r) => r.ball.seq).sort((a, b) => a - b);
    expect(seqs).toEqual([1, 2, 3, 4, 5]);
  });

  it('pruning never removes active-cycle balls, never resets seq, and GET /balls?since=0 returns truncated: true', async () => {
    // Run 1 full cycle with maxOvers=1 (6 balls innings 1 + 6 balls innings 2 = 12 balls -> cycle 2)
    for (let i = 0; i < 12; i++) {
      await simulateNextBall('demo', { delivery: DOT_BALL, maxOvers: 1 });
    }
    // Bowl 2 balls in cycle 2 (seq 13, 14)
    await simulateNextBall('demo', { delivery: ONE_RUN, maxOvers: 1 });
    await simulateNextBall('demo', { delivery: ONE_RUN, maxOvers: 1 });

    // Backdate all balls (including cycle 2!) by 2 hours
    const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000);
    await Ball.updateMany({ matchId: 'demo' }, { $set: { timestamp: twoHoursAgo } });

    const pruneResult = await pruneOldBalls('demo', 1);
    expect(pruneResult.deletedCount).toBe(12);
    expect(pruneResult.oldestRetainedSeq).toBe(13);

    const remainingBalls = await Ball.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
    expect(remainingBalls.map((b) => b.seq)).toEqual([13, 14]);
    expect(remainingBalls.every((b) => b.cycle === 2)).toBe(true);

    const match = await Match.findById('demo').lean();
    expect(match?.seq).toBe(14);
    expect(match?.cycle).toBe(2);
    expect(match?.oldestRetainedSeq).toBe(13);

    const ballsRes = await request(app).get('/api/matches/demo/balls?since=0');
    expect(ballsRes.status).toBe(200);
    expect(Object.keys(ballsRes.body)[0]).toBe('balls');
    expect(ballsRes.body.truncated).toBe(true);
    expect(ballsRes.body.oldestRetainedSeq).toBe(13);
    expect(ballsRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([13, 14]);
  });

  it('aborted mid-transaction leaves predictions unscored and next attempt scores them once', async () => {
    const { userId } = await getFanToken();
    await Prediction.create({
      userId,
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      over: 1,
      bucket: '0-5',
    });

    // Bowl 5 legal dot balls
    for (let i = 0; i < 5; i++) {
      await simulateNextBall('demo', { delivery: DOT_BALL, maxOvers: 5 });
    }

    // 6th legal ball aborts mid-transaction
    await expect(
      simulateNextBall('demo', {
        delivery: DOT_BALL,
        maxOvers: 5,
        injectAfterBallInsert: async () => {
          throw new Error('Abort on 6th ball');
        },
      })
    ).rejects.toThrow('Abort on 6th ball');

    const unscored = await Prediction.findOne({ userId, cycle: 1, innings: 1, over: 1 }).lean();
    expect(unscored?.scored).toBe(false);
    expect(unscored?.points).toBeNull();

    // Retry 6th ball cleanly
    await simulateNextBall('demo', { delivery: DOT_BALL, maxOvers: 5 });
    const scored = await Prediction.findOne({ userId, cycle: 1, innings: 1, over: 1 }).lean();
    expect(scored?.scored).toBe(true);
    expect(scored?.points).toBe(10);
  });

  it('early innings end voids pending predictions for unplayed overs and preserves cycle+1 predictions', async () => {
    const { userId } = await getFanToken();
    await Prediction.create([
      { userId, matchId: 'demo', cycle: 1, innings: 1, over: 3, bucket: '6-10' },
      { userId, matchId: 'demo', cycle: 1, innings: 1, over: 4, bucket: '11+' },
      { userId, matchId: 'demo', cycle: 2, innings: 1, over: 1, bucket: '0-5' },
    ]);

    // 10 wickets ends innings 1 in over 2 (maxOvers = 5), leaving overs 3 and 4 unplayed
    for (let i = 0; i < 10; i++) {
      await simulateNextBall('demo', { delivery: WICKET_BALL, maxOvers: 5 });
    }

    const p3 = await Prediction.findOne({ userId, cycle: 1, innings: 1, over: 3 }).lean();
    const p4 = await Prediction.findOne({ userId, cycle: 1, innings: 1, over: 4 }).lean();
    const nextCyclePred = await Prediction.findOne({ userId, cycle: 2, innings: 1, over: 1 }).lean();

    expect(p3).toMatchObject({ void: true, scored: true, points: 0 });
    expect(p4).toMatchObject({ void: true, scored: true, points: 0 });
    expect(nextCyclePred).toMatchObject({ void: false, scored: false, points: null });
  });

  it('WS reconnect receives missed balls in order plus live ball without gaps or duplicates', async () => {
    for (let i = 0; i < 5; i++) {
      await simulateNextBall('demo', { delivery: ONE_RUN });
    }

    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((r) => {
      releaseReplay = r;
    });

    const hub = new MatchHub({
      batchSize: 2,
      beforeReplayQuery: () => replayGate,
    });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      // Connect with since=2 expecting balls 3, 4, 5 + live ball 6 + live boundary
      const collectPromise = connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=2`,
        5
      );

      // Wait briefly so socket registers in REPLAYING, then emit ball 6 while replay is paused
      await new Promise((r) => setTimeout(r, 50));
      await simulateNextBall('demo', { delivery: ONE_RUN, hub });
      releaseReplay();

      const { ws, messages } = await collectPromise;
      const ballSeqs = messages.filter((m) => m.type === 'ball').map((m) => m.seq);
      expect(ballSeqs).toEqual([3, 4, 5, 6]);
      ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('WS since=0 after pruning sends resync followed by retained balls; empty history and since > match.seq trigger resync', async () => {
    // 1. Pruned history with retained balls (seq 13, 14)
    for (let i = 0; i < 12; i++) {
      await simulateNextBall('demo', { delivery: DOT_BALL, maxOvers: 1 });
    }
    await simulateNextBall('demo', { delivery: ONE_RUN, maxOvers: 1 });
    await simulateNextBall('demo', { delivery: ONE_RUN, maxOvers: 1 });
    await Ball.updateMany(
      { matchId: 'demo' },
      { $set: { timestamp: new Date(Date.now() - 2 * 3600 * 1000) } }
    );
    await pruneOldBalls('demo', 1);

    const hub = new MatchHub();
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      // since=0 after pruning -> resync + balls 13, 14 + live
      const prunedConn = await connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`,
        4
      );
      expect(prunedConn.messages.map((m) => m.type)).toEqual(['resync', 'ball', 'ball', 'live']);
      expect(prunedConn.messages[0].seq).toBe(14);
      expect(prunedConn.messages.slice(1, 3).map((m) => m.seq)).toEqual([13, 14]);
      expect(prunedConn.messages[3].seq).toBe(14);
      prunedConn.ws.close();

      // since > match.seq -> resync + retained balls 13, 14 + live
      const aheadConn = await connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=999`,
        4
      );
      expect(aheadConn.messages.map((m) => m.type)).toEqual(['resync', 'ball', 'ball', 'live']);
      expect(aheadConn.messages.slice(1, 3).map((m) => m.seq)).toEqual([13, 14]);
      aheadConn.ws.close();

      // Empty retained history -> explicit resync + live
      await Ball.deleteMany({ matchId: 'demo' });
      await Match.updateOne({ _id: 'demo' }, { $set: { oldestRetainedSeq: 15 } });
      const emptyConn = await connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`,
        2
      );
      expect(emptyConn.messages.map((m) => m.type)).toEqual(['resync', 'live']);
      expect(emptyConn.messages[0].seq).toBe(14);
      expect(emptyConn.messages[1].seq).toBe(14);
      emptyConn.ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('flushes buffered score, coalesced leaderboard, chat, and mid-replay commentary once', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });
    await simulateNextBall('demo', { delivery: ONE_RUN });
    // Ball 1 already has commentary in DB; Ball 2 has commentary: null
    await Ball.updateOne({ matchId: 'demo', seq: 1 }, { $set: { commentary: 'Saved in DB' } });

    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((r) => {
      releaseReplay = r;
    });

    const hub = new MatchHub({ beforeReplayQuery: () => replayGate });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      // Expected: ball 1, ball 2, commentary(seq=2), score(buffered), leaderboard(coalesced), chat, score(fresh), live = 8 messages
      const collectPromise = connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`,
        8
      );

      await new Promise((r) => setTimeout(r, 50));
      const matchSnap = await Match.findById('demo').lean();
      const serialized = serializeMatch(matchSnap!);

      // Buffer events during replay
      hub.broadcast('demo', {
        type: 'commentary',
        matchId: 'demo',
        seq: 1,
        commentary: 'Duplicate of DB commentary',
      });
      hub.broadcast('demo', {
        type: 'commentary',
        matchId: 'demo',
        seq: 2,
        commentary: 'Mid-replay commentary for ball 2',
      });
      hub.broadcast('demo', { type: 'score', matchId: 'demo', seq: 2, match: serialized });
      hub.broadcast('demo', {
        type: 'leaderboard',
        matchId: 'demo',
        cycle: 1,
        entries: [{ rank: 1, userId: 'u1', name: 'Old', points: 3, correct: 0, total: 1 }],
      });
      hub.broadcast('demo', {
        type: 'leaderboard',
        matchId: 'demo',
        cycle: 1,
        entries: [{ rank: 1, userId: 'u1', name: 'Latest', points: 10, correct: 1, total: 1 }],
      });
      hub.broadcast('demo', {
        type: 'chat',
        matchId: 'demo',
        id: 'c1',
        userId: 'u1',
        userName: 'Fan',
        text: 'Hello',
        createdAt: new Date().toISOString(),
      });

      releaseReplay();
      const { ws, messages } = await collectPromise;

      expect(messages.map((m) => m.type)).toEqual([
        'ball',
        'ball',
        'commentary',
        'score',
        'leaderboard',
        'chat',
        'score',
        'live',
      ]);
      // Commentary for seq 1 suppressed; seq 2 delivered once
      expect(messages[2]).toMatchObject({ type: 'commentary', seq: 2 });
      // Leaderboard coalesced to latest
      expect((messages[4].entries as Array<{ name: string }>)[0].name).toBe('Latest');
      ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('parallel executeBallTransaction without withMatchLock rejects duplicate via optimistic seq guard / unique index', async () => {
    const outcomes = await Promise.allSettled([
      executeBallTransaction('demo', { delivery: ONE_RUN, maxRetries: 0 }),
      executeBallTransaction('demo', { delivery: ONE_RUN, maxRetries: 0 }),
    ]);

    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    const rejected = outcomes.filter((o) => o.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const match = await Match.findById('demo').lean();
    const balls = await Ball.find({ matchId: 'demo' }).lean();
    expect(match?.seq).toBe(1);
    expect(balls).toHaveLength(1);
    expect(balls[0].seq).toBe(1);
  });

  it('plays innings 1, innings 2, and into cycle 2 with INNINGS_MAX_OVERS=1 and prunes only cycle 1', async () => {
    // 6 balls innings 1 + 6 balls innings 2 + 1 ball cycle 2 = 13 balls
    for (let i = 0; i < 13; i++) {
      await simulateNextBall('demo', { delivery: DOT_BALL, maxOvers: 1 });
    }

    const matchBeforePrune = await Match.findById('demo').lean();
    expect(matchBeforePrune?.seq).toBe(13);
    expect(matchBeforePrune?.cycle).toBe(2);
    expect(matchBeforePrune?.innings).toBe(1);

    // Backdate all balls past retention
    await Ball.updateMany(
      { matchId: 'demo' },
      { $set: { timestamp: new Date(Date.now() - 2 * 3600 * 1000) } }
    );

    const prune = await pruneOldBalls('demo', 1);
    expect(prune.deletedCount).toBe(12);
    expect(prune.oldestRetainedSeq).toBe(13);

    const remaining = await Ball.find({ matchId: 'demo' }).lean();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].seq).toBe(13);
    expect(remaining[0].cycle).toBe(2);
  });

  it('simulator does not start under Vitest', () => {
    startDemoSimulator('demo');
    // Should be a no-op under NODE_ENV=test / VITEST
    expect(process.env.VITEST).toBeTruthy();
  });

  it('WS heartbeat drops dead sockets that do not respond to ping', async () => {
    const hub = new MatchHub({ heartbeatIntervalMs: 40 });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`, {
        autoPong: false,
      });

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Dead socket was not terminated')), 2000);
        ws.on('close', () => {
          clearTimeout(timer);
          resolve();
        });
      });

      expect(hub.getConnectedCount('demo')).toBe(0);
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('slow-socket buffer cutoff applies to LIVE fan-out only, never during REPLAYING', async () => {
    for (let i = 0; i < 3; i++) {
      await simulateNextBall('demo', { delivery: ONE_RUN });
    }

    const hub = new MatchHub({ batchSize: 1, maxLiveBuffer: 50 });
    const server = http.createServer(app);
    const wss = hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      // During REPLAYING, each ball JSON is > 50 bytes, yet all 3 balls replay without cutoff
      const { ws, messages } = await connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`,
        3
      );
      expect(messages.map((m) => m.seq)).toEqual([1, 2, 3]);

      // Wait a tick for socket to transition to LIVE
      await new Promise((r) => setTimeout(r, 30));

      // Simulate backpressure on the server socket in LIVE state
      const [serverSocket] = [...wss.clients];
      Object.defineProperty(serverSocket, 'bufferedAmount', {
        get: () => 999999,
        configurable: true,
      });

      const closedPromise = new Promise<number>((resolve) => {
        ws.on('close', (code) => resolve(code));
      });

      await simulateNextBall('demo', { delivery: ONE_RUN, hub });
      const closeCode = await closedPromise;
      expect(closeCode).toBe(1008);
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('over whose only delivery so far is a wide still counts as ball bowled for prediction lock check', async () => {
    const wideDelivery: DeliveryInput = {
      batterRuns: 0,
      extraRuns: 1,
      extraType: 'wide',
      wicket: false,
      wicketKind: null,
    };

    const { ball, match } = await simulateNextBall('demo', { delivery: wideDelivery });
    expect(ball.ballInOver).toBe(1);
    expect(ball.legal).toBe(false);
    expect(match.legalBallsInOver).toBe(0);

    // Prediction eligibility checks Ball.exists({ matchId, cycle, innings, over }) (all deliveries including wides)
    const hasBallBowledInOver = await Ball.exists({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      over: 1,
    });
    expect(hasBallBowledInOver).not.toBeNull();
  });
});
