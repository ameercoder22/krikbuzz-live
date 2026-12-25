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
import { MatchHub } from '../../src/services/realtime/hub.js';
import { simulateNextBall } from '../../src/services/simulator.js';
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

const WIDE_BALL: DeliveryInput = {
  batterRuns: 0,
  extraRuns: 1,
  extraType: 'wide',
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

const SIX_RUNS: DeliveryInput = {
  batterRuns: 6,
  extraRuns: 0,
  extraType: 'none',
  wicket: false,
  wicketKind: null,
};

async function createFan(
  name: string,
  emailPrefix?: string
): Promise<{ token: string; userId: string; name: string }> {
  const slug = emailPrefix ?? `${name.toLowerCase().replace(/[^a-z0-9]/g, '')}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const res = await request(app).post('/api/auth/signup').send({
    email: `${slug}@example.com`,
    password: 'password123',
    name,
  });
  expect(res.status).toBe(201);
  return {
    token: res.body.token as string,
    userId: res.body.user.id as string,
    name: res.body.user.name as string,
  };
}

function connectWs(url: string): Promise<{
  ws: WebSocket;
  waitForMessage: (
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs?: number
  ) => Promise<Record<string, unknown>>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const received: Array<Record<string, unknown>> = [];
    const waiters: Array<{
      predicate: (msg: Record<string, unknown>) => boolean;
      resolve: (msg: Record<string, unknown>) => void;
      timer: ReturnType<typeof setTimeout>;
    }> = [];

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as Record<string, unknown>;
      received.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].predicate(msg)) {
          clearTimeout(waiters[i].timer);
          const w = waiters.splice(i, 1)[0];
          w.resolve(msg);
        }
      }
    });

    ws.on('open', () => {
      resolve({
        ws,
        waitForMessage(predicate, timeoutMs = 5000) {
          const existing = received.find(predicate);
          if (existing) {
            return Promise.resolve(existing);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const idx = waiters.findIndex((w) => w.timer === timer);
              if (idx >= 0) waiters.splice(idx, 1);
              rej(
                new Error(
                  `Timed out waiting for WS message; received: ${JSON.stringify(received.map((m) => m.type))}`
                )
              );
            }, timeoutMs);
            waiters.push({ predicate, resolve: res, timer });
          });
        },
      });
    });

    ws.on('error', reject);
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
  await replSet.stop();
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
});

describe('Milestone 4: Predictions & Leaderboard Contract', () => {
  it('requires auth for GET and POST /predictions', async () => {
    const getRes = await request(app).get('/api/matches/demo/predictions');
    expect(getRes.status).toBe(401);

    const postRes = await request(app).post('/api/matches/demo/predictions').send({
      innings: 1,
      over: 1,
      bucket: '0-5',
    });
    expect(postRes.status).toBe(401);
  });

  it('validates prediction payload strictly and returns 404 for unknown match', async () => {
    const fan = await createFan('Alice');

    for (const badBody of [
      { innings: 1, over: 1, bucket: '0-6' },
      { innings: 1, over: 1, bucket: '' },
      { innings: 0, over: 1, bucket: '0-5' },
      { innings: 3, over: 1, bucket: '0-5' },
      { innings: '1', over: 1, bucket: '0-5' },
      { innings: 1, over: 0, bucket: '0-5' },
      { innings: 1, over: -1, bucket: '0-5' },
      { innings: 1, over: 1.5, bucket: '0-5' },
    ]) {
      const res = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send(badBody);
      expect(res.status).toBe(400);
    }

    const postMissing = await request(app)
      .post('/api/matches/unknown-match/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(postMissing.status).toBe(404);

    const getMissing = await request(app)
      .get('/api/matches/unknown-match/predictions')
      .set('Authorization', `Bearer ${fan.token}`);
    expect(getMissing.status).toBe(404);

    const lbMissing = await request(app).get('/api/matches/unknown-match/leaderboard');
    expect(lbMissing.status).toBe(404);
  });

  it('creates prediction with server-assigned cycle, isolates GET /predictions per user, and rejects duplicates', async () => {
    const alice = await createFan('Alice');
    const bob = await createFan('Bob');

    // Client tries to spoof cycle: 99 — server must ignore it and persist cycle: 1
    const createRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10', cycle: 99 });

    expect(createRes.status).toBe(201);
    expect(createRes.body.prediction).toMatchObject({
      matchId: 'demo',
      userId: alice.userId,
      cycle: 1,
      innings: 1,
      over: 1,
      bucket: '6-10',
      points: null,
      scored: false,
      void: false,
    });

    // Duplicate by same user -> 409
    const dupRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error).toMatch(/already predicted/i);

    // Different user can still predict the same over -> 201
    const bobRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(bobRes.status).toBe(201);

    // Each user sees only their own predictions
    const aliceList = await request(app)
      .get('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${alice.token}`);
    expect(aliceList.status).toBe(200);
    expect(aliceList.body.predictions).toHaveLength(1);
    expect(aliceList.body.predictions[0].userId).toBe(alice.userId);

    const bobList = await request(app)
      .get('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobList.status).toBe(200);
    expect(bobList.body.predictions).toHaveLength(1);
    expect(bobList.body.predictions[0].userId).toBe(bob.userId);
  });

  it('rejects wrong future overs and locks an over after a legal ball or a wide-only ball', async () => {
    const fan = await createFan('Alice');

    // Wrong over when (1, 1) is open
    const wrongOver = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 2, bucket: '0-5' });
    expect(wrongOver.status).toBe(409);
    expect(wrongOver.body.openPrediction).toEqual({ cycle: 1, innings: 1, over: 1 });

    const wrongInnings = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 2, over: 1, bucket: '0-5' });
    expect(wrongInnings.status).toBe(409);

    // Bowl a wide-only delivery (legalBallsInOver stays 0)
    await simulateNextBall('demo', { delivery: WIDE_BALL });

    const lockedAfterWide = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(lockedAfterWide.status).toBe(409);
    expect(lockedAfterWide.body.error).toMatch(/locked/i);
    expect(lockedAfterWide.body.openPrediction).toEqual({ cycle: 1, innings: 1, over: 2 });

    // Over 2 is now open
    const over2Ok = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 2, bucket: '6-10' });
    expect(over2Ok.status).toBe(201);

    // Finish over 1 (6 legal balls) -> start of over 2 with 0 balls bowled, still locked for over 1 and open for over 2
    for (let i = 0; i < 6; i++) {
      await simulateNextBall('demo', { delivery: DOT_BALL });
    }

    const matchAfterOver1 = await request(app).get('/api/matches');
    expect(matchAfterOver1.body.matches[0].openPrediction).toEqual({
      cycle: 1,
      innings: 1,
      over: 2,
    });

    // First legal ball of over 2 locks over 2 and opens over 3
    await simulateNextBall('demo', { delivery: ONE_RUN });
    const fan2 = await createFan('Bob');
    const over2Locked = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan2.token}`)
      .send({ innings: 1, over: 2, bucket: '0-5' });
    expect(over2Locked.status).toBe(409);

    const over3Open = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan2.token}`)
      .send({ innings: 1, over: 3, bucket: '0-5' });
    expect(over3Open.status).toBe(201);
  });

  it('handles innings change (full overs and early all-out) and cycle+1 rollover', async () => {
    const fan = await createFan('Alice');
    const maxOvers = env.INNINGS_MAX_OVERS;

    // Early all-out ends innings 1 and opens innings 2 over 1
    for (let i = 0; i < 10; i++) {
      await simulateNextBall('demo', { delivery: WICKET_BALL, maxOvers });
    }

    const afterAllOut = await request(app).get('/api/matches');
    expect(afterAllOut.body.matches[0].innings).toBe(2);
    expect(afterAllOut.body.matches[0].over).toBe(1);
    expect(afterAllOut.body.matches[0].openPrediction).toEqual({
      cycle: 1,
      innings: 2,
      over: 1,
    });

    const inn2Over1 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 2, over: 1, bucket: '0-5' });
    expect(inn2Over1.status).toBe(201);
    expect(inn2Over1.body.prediction.cycle).toBe(1);

    // Move to a fresh state at final over of innings 1 with 1 ball left
    await Match.updateOne(
      { _id: 'demo' },
      {
        $set: {
          cycle: 1,
          innings: 1,
          over: maxOvers,
          legalBallsInOver: 0,
          currentOverRuns: 0,
          'innings1.wickets': 0,
        },
      }
    );
    await simulateNextBall('demo', { delivery: ONE_RUN, maxOvers });
    const afterInn1LastOverBall1 = await request(app).get('/api/matches');
    expect(afterInn1LastOverBall1.body.matches[0].openPrediction).toEqual({
      cycle: 1,
      innings: 2,
      over: 1,
    });

    // Move to final over of innings 2 with 0 balls bowled, then bowl 1 dot ball -> opens cycle 2, innings 1, over 1
    await Match.updateOne(
      { _id: 'demo' },
      {
        $set: {
          cycle: 1,
          innings: 2,
          over: maxOvers,
          legalBallsInOver: 0,
          currentOverRuns: 0,
          target: 100,
          'innings2.runs': 0,
          'innings2.wickets': 0,
        },
      }
    );
    await simulateNextBall('demo', { delivery: DOT_BALL, maxOvers });

    const midFinalOver = await request(app).get('/api/matches');
    expect(midFinalOver.body.matches[0].cycle).toBe(1);
    expect(midFinalOver.body.matches[0].openPrediction).toEqual({
      cycle: 2,
      innings: 1,
      over: 1,
    });

    const cycle2Pred = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5', cycle: 1 });
    expect(cycle2Pred.status).toBe(201);
    expect(cycle2Pred.body.prediction.cycle).toBe(2);

    // Finish innings 2 -> rolls over to cycle 2; cycle 2 prediction survives unscored
    for (let i = 0; i < 5; i++) {
      await simulateNextBall('demo', { delivery: DOT_BALL, maxOvers });
    }
    const storedCycle2Pred = await Prediction.findById(cycle2Pred.body.prediction.id).lean();
    expect(storedCycle2Pred).toMatchObject({
      cycle: 2,
      innings: 1,
      over: 1,
      void: false,
      scored: false,
      points: null,
    });

    // Play over 1 of cycle 2 (6 dot balls = 0 runs -> exact match for '0-5' = 10 pts)
    for (let i = 0; i < 6; i++) {
      await simulateNextBall('demo', { delivery: DOT_BALL, maxOvers });
    }
    const scoredCycle2Pred = await Prediction.findById(cycle2Pred.body.prediction.id).lean();
    expect(scoredCycle2Pred).toMatchObject({
      cycle: 2,
      scored: true,
      void: false,
      points: 10,
    });
  });

  it('serializes POST /predictions with simulateNextBall under withMatchLock', async () => {
    const fan = await createFan('LockTester');

    let enteredBallTx!: () => void;
    const ballTxEntered = new Promise<void>((r) => {
      enteredBallTx = r;
    });
    let releaseBallTx!: () => void;
    const ballTxGate = new Promise<void>((r) => {
      releaseBallTx = r;
    });

    // Start ball 1 holding the match lock mid-transaction
    const ballPromise = simulateNextBall('demo', {
      delivery: ONE_RUN,
      injectAfterBallInsert: async () => {
        enteredBallTx();
        await ballTxGate;
      },
    });

    await ballTxEntered;

    // Concurrent prediction must wait for the lock and observe the committed ball -> 409 locked
    let predSettled = false;
    const predPromise = request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' })
      .then((res) => {
        predSettled = true;
        return res;
      });

    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 40));
    expect(predSettled).toBe(false);

    releaseBallTx();
    await ballPromise;
    const predRes = await predPromise;

    expect(predRes.status).toBe(409);
    expect(predRes.body.error).toMatch(/locked/i);
    expect(await Prediction.countDocuments({ matchId: 'demo' })).toBe(0);
  });

  it('aggregates leaderboard across all cycles, excludes void/unscored, and sorts by points DESC, correct DESC, name ASC', async () => {
    const emptyLb = await request(app).get('/api/matches/demo/leaderboard');
    expect(emptyLb.status).toBe(200);
    expect(emptyLb.body).toEqual({ matchId: 'demo', entries: [] });

    const charlie = await createFan('charlie');
    const alice = await createFan('Alice');
    const bob = await createFan('Bob');
    const dave = await createFan('Dave');

    await Prediction.create([
      // Alice: cycle 1 exact (10), cycle 2 adjacent (3) -> 13 pts, 1 correct, 2 total
      {
        userId: alice.userId,
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 1,
        bucket: '0-5',
        points: 10,
        scored: true,
        void: false,
      },
      {
        userId: alice.userId,
        matchId: 'demo',
        cycle: 2,
        innings: 1,
        over: 1,
        bucket: '6-10',
        points: 3,
        scored: true,
        void: false,
      },
      // Void & unscored must NOT count toward points or total
      {
        userId: alice.userId,
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 4,
        bucket: '11+',
        points: 0,
        scored: true,
        void: true,
      },
      {
        userId: alice.userId,
        matchId: 'demo',
        cycle: 3,
        innings: 1,
        over: 1,
        bucket: '0-5',
        points: null,
        scored: false,
        void: false,
      },
      // Bob: 13 pts, 1 correct, 2 total (ties Alice on points & correct; name 'Bob' > 'Alice')
      {
        userId: bob.userId,
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 1,
        bucket: '0-5',
        points: 10,
        scored: true,
        void: false,
      },
      {
        userId: bob.userId,
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 2,
        bucket: '6-10',
        points: 3,
        scored: true,
        void: false,
      },
      // charlie: 13 pts, 0 correct (4x adjacent = 12? No, make 13 impossible with only 3/0 — use 10 for tie-break against Dave!)
      {
        userId: charlie.userId,
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 1,
        bucket: '0-5',
        points: 10,
        scored: true,
        void: false,
      },
      // Dave: 9 pts (3x adjacent), 0 correct, 3 total
      {
        userId: dave.userId,
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 1,
        bucket: '6-10',
        points: 3,
        scored: true,
        void: false,
      },
      {
        userId: dave.userId,
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 2,
        bucket: '6-10',
        points: 3,
        scored: true,
        void: false,
      },
      {
        userId: dave.userId,
        matchId: 'demo',
        cycle: 2,
        innings: 1,
        over: 1,
        bucket: '6-10',
        points: 3,
        scored: true,
        void: false,
      },
    ]);

    // Also add a lower-case tie with Dave? Let's verify exact points + correct + case-insensitive name ordering:
    // Add Eve with 10 pts, 0 correct (via 10 test points) to explicitly test correct DESC tie-break against charlie (10 pts, 1 correct)
    const eve = await createFan('aaron-more-misses');
    await Prediction.create([
      {
        userId: eve.userId,
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 1,
        bucket: '6-10',
        points: 3,
        scored: true,
        void: false,
      },
      {
        userId: eve.userId,
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 2,
        bucket: '6-10',
        points: 7, // synthetic scored tie total = 10 pts, 0 exact (correct === 0)
        scored: true,
        void: false,
      },
    ]);

    // Add 'aarav' with 13 pts, 1 correct to test case-insensitive name ASC against 'Alice' and 'Bob'
    const aarav = await createFan('aarav');
    await Prediction.create([
      {
        userId: aarav.userId,
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 1,
        bucket: '0-5',
        points: 10,
        scored: true,
        void: false,
      },
      {
        userId: aarav.userId,
        matchId: 'demo',
        cycle: 2,
        innings: 1,
        over: 1,
        bucket: '6-10',
        points: 3,
        scored: true,
        void: false,
      },
    ]);

    const res = await request(app).get('/api/matches/demo/leaderboard');
    expect(res.status).toBe(200);
    expect(res.body.entries).toEqual([
      { rank: 1, userId: aarav.userId, name: 'aarav', points: 13, correct: 1, total: 2 },
      { rank: 2, userId: alice.userId, name: 'Alice', points: 13, correct: 1, total: 2 },
      { rank: 3, userId: bob.userId, name: 'Bob', points: 13, correct: 1, total: 2 },
      { rank: 4, userId: charlie.userId, name: 'charlie', points: 10, correct: 1, total: 1 },
      {
        rank: 5,
        userId: eve.userId,
        name: 'aaron-more-misses',
        points: 10,
        correct: 0,
        total: 2,
      },
      { rank: 6, userId: dave.userId, name: 'Dave', points: 9, correct: 0, total: 3 },
    ]);
  });

  it('includes openPrediction in WS snapshots and broadcasts all-cycles leaderboard entries after an over ends', async () => {
    const alice = await createFan('Alice');
    const bob = await createFan('Bob');

    // Prior cycle scored prediction to prove WS broadcast sums across ALL cycles
    await Prediction.create({
      userId: bob.userId,
      matchId: 'demo',
      cycle: 0,
      innings: 1,
      over: 1,
      bucket: '0-5',
      points: 3,
      scored: true,
      void: false,
    });

    // Alice predicts over 1 of cycle 1 as '0-5'; Bob predicts '11+'
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ innings: 1, over: 1, bucket: '11+' });

    const hub = new MatchHub();
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      const client = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);

      const initialLive = await client.waitForMessage((m) => m.type === 'live');
      expect((initialLive.match as { openPrediction: unknown }).openPrediction).toEqual({
        cycle: 1,
        innings: 1,
        over: 1,
      });

      // First ball locks over 1 -> score snapshot reports openPrediction = over 2
      await simulateNextBall('demo', { delivery: DOT_BALL, hub });
      const scoreAfterBall1 = await client.waitForMessage(
        (m) => m.type === 'score' && m.seq === 1
      );
      expect((scoreAfterBall1.match as { openPrediction: unknown }).openPrediction).toEqual({
        cycle: 1,
        innings: 1,
        over: 2,
      });

      // Remaining 5 dot balls complete over 1 (0 runs -> Alice exact 10, Bob miss 0 + prior cycle 3 = 3)
      for (let i = 0; i < 5; i++) {
        await simulateNextBall('demo', { delivery: DOT_BALL, hub });
      }

      const lbMsg = await client.waitForMessage((m) => m.type === 'leaderboard');
      const getLbRes = await request(app).get('/api/matches/demo/leaderboard');

      expect(lbMsg).toMatchObject({
        type: 'leaderboard',
        matchId: 'demo',
        cycle: 1,
      });
      expect(lbMsg.entries).toEqual([
        { rank: 1, userId: alice.userId, name: 'Alice', points: 10, correct: 1, total: 1 },
        { rank: 2, userId: bob.userId, name: 'Bob', points: 3, correct: 0, total: 2 },
      ]);
      expect(lbMsg.entries).toEqual(getLbRes.body.entries);

      // Verify six-run over doesn't break anything when scored too
      await simulateNextBall('demo', { delivery: SIX_RUNS, hub });

      client.ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('rejects revoked tokens (incremented tokenVersion) and deleted users with 401, while current tokens work and fans stay fans', async () => {
    const fan = await createFan('Alice', 'alice-revoked');

    // Simulate operator reset by incrementing tokenVersion
    await User.updateOne({ _id: fan.userId }, { $inc: { tokenVersion: 1 } });

    const staleGet = await request(app)
      .get('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`);
    expect(staleGet.status).toBe(401);

    const stalePost = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(stalePost.status).toBe(401);

    // Re-login issues a token with the current tokenVersion -> works
    const relogin = await request(app).post('/api/auth/login').send({
      email: 'alice-revoked@example.com',
      password: 'password123',
    });
    expect(relogin.status).toBe(200);
    const currentToken = relogin.body.token as string;

    const freshPost = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${currentToken}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(freshPost.status).toBe(201);

    const freshGet = await request(app)
      .get('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${currentToken}`);
    expect(freshGet.status).toBe(200);
    expect(freshGet.body.predictions).toHaveLength(1);

    // Even if DB role is elevated without re-login, a fan JWT cannot gain admin access
    await User.updateOne({ _id: fan.userId }, { $set: { role: 'admin' } });
    const fanAdminAttempt = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${currentToken}`);
    expect(fanAdminAttempt.status).toBe(403);

    // Deleting the user immediately revokes their active token with 401
    await User.deleteOne({ _id: fan.userId });

    const deletedGet = await request(app)
      .get('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${currentToken}`);
    expect(deletedGet.status).toBe(401);

    const deletedPost = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${currentToken}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(deletedPost.status).toBe(401);
  });
});
