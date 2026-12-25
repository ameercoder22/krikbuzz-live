import http from 'node:http';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { WebSocket } from 'ws';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { seedInitialData } from '../../src/db/seed.js';
import { User } from '../../src/models/User.js';
import { Match } from '../../src/models/Match.js';
import { Ball } from '../../src/models/Ball.js';
import { SimulationRequest, ensureDurableSimulationRequestIndexes } from '../../src/models/SimulationRequest.js';
import { SimulatorLease } from '../../src/models/SimulatorLease.js';
import { acquireLease } from '../../src/services/lease.js';
import { MatchHub, serializeMatch } from '../../src/services/realtime/hub.js';
import {
  demoSimulator,
  executeBallTransaction,
  getSimulationRequestStatus,
  simulateNextBall,
} from '../../src/services/simulator.js';
import type { DeliveryInput } from '../../src/services/scoring.js';

let replSet: MongoMemoryReplSet;
const app = createApp();

const ONE_RUN: DeliveryInput = {
  batterRuns: 1,
  extraRuns: 0,
  extraType: 'none',
  wicket: false,
  wicketKind: null,
};

async function getAdminToken(): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({
    email: env.ADMIN_EMAIL,
    password: env.ADMIN_PASSWORD,
  });
  return res.body.token as string;
}

async function getFanToken(): Promise<string> {
  const res = await request(app).post('/api/auth/signup').send({
    email: `fan-${Date.now()}-${Math.random()}@example.com`,
    password: 'password123',
    name: 'Test Fan',
  });
  return res.body.token as string;
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  await mongoose.connect(replSet.getUri());
  await SimulationRequest.init();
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
    SimulationRequest.deleteMany({}),
    SimulatorLease.deleteMany({}),
  ]);
  await seedInitialData();
  await demoSimulator.tryAcquire();
});

describe('Finding 1: Simulation idempotency & request status', () => {
  it('delivers only one ball when POST /simulate is retried with the same Idempotency-Key / requestId', async () => {
    const adminToken = await getAdminToken();
    const requestId = 'req-idempotent-001';

    const first = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', requestId)
      .send({ requestId });

    expect(first.status).toBe(200);
    expect(first.body.ball.seq).toBe(1);
    expect(first.body.match.seq).toBe(1);
    expect(first.body.requestId).toBe(requestId);
    expect(first.body.replayed).toBe(false);

    const second = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', requestId)
      .send({ requestId });

    expect(second.status).toBe(200);
    expect(second.body.ball.seq).toBe(1);
    expect(second.body.match.seq).toBe(1);
    expect(second.body.requestId).toBe(requestId);
    expect(second.body.replayed).toBe(true);

    expect(await Ball.countDocuments({ matchId: 'demo' })).toBe(1);
    expect((await Match.findById('demo').lean())?.seq).toBe(1);
  });

  it('prevents duplicate delivery when parallel executeBallTransaction calls share the same requestId', async () => {
    const requestId = 'req-parallel-001';
    const [a, b] = await Promise.all([
      executeBallTransaction('demo', { delivery: ONE_RUN, requestId }),
      executeBallTransaction('demo', { delivery: ONE_RUN, requestId }),
    ]);

    expect(a.ball.seq).toBe(1);
    expect(b.ball.seq).toBe(1);
    expect([a.replayed ?? false, b.replayed ?? false].sort()).toEqual([false, true]);
    expect(await Ball.countDocuments({ matchId: 'demo' })).toBe(1);
    expect((await Match.findById('demo').lean())?.seq).toBe(1);
  });

  it('returns the original committed ball and latest match snapshot after subsequent balls advance match.seq', async () => {
    const adminToken = await getAdminToken();
    const requestId = 'req-advance-001';

    const first = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', requestId)
      .send({ requestId });
    expect(first.status).toBe(200);
    expect(first.body.ball.seq).toBe(1);

    // Another ball advances the match to seq 2
    const next = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', 'req-advance-002')
      .send({ requestId: 'req-advance-002' });
    expect(next.status).toBe(200);
    expect(next.body.ball.seq).toBe(2);

    // Retrying the first requestId must NOT deliver seq 3
    const retry = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', requestId)
      .send({ requestId });
    expect(retry.status).toBe(200);
    expect(retry.body.replayed).toBe(true);
    expect(retry.body.ball.seq).toBe(1);
    expect(retry.body.match.seq).toBe(2);

    const status = await request(app)
      .get(`/api/matches/demo/simulate/${requestId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(status.status).toBe(200);
    expect(status.body.status).toBe('committed');
    expect(status.body.ball.seq).toBe(1);
    expect(status.body.match.seq).toBe(2);

    expect(await Ball.countDocuments({ matchId: 'demo' })).toBe(2);
  });

  it('confirms a committed requestId even after the simulator lease is released', async () => {
    const adminToken = await getAdminToken();
    const requestId = 'req-lease-loss-001';

    const first = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', requestId)
      .send({ requestId });
    expect(first.status).toBe(200);

    await demoSimulator.release();

    const replay = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', requestId)
      .send({ requestId });
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.ball.seq).toBe(1);

    const status = await request(app)
      .get(`/api/matches/demo/simulate/${requestId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(status.status).toBe(200);
    expect(status.body.status).toBe('committed');
    expect(status.body.ball.seq).toBe(1);
  });

  it('rolls back SimulationRequest atomically on mid-transaction failure so retry delivers cleanly', async () => {
    const requestId = 'req-rollback-001';

    await expect(
      simulateNextBall('demo', {
        delivery: ONE_RUN,
        requestId,
        injectAfterBallInsert: async () => {
          throw new Error('Injected failure after insert');
        },
      })
    ).rejects.toThrow('Injected failure after insert');

    expect(await SimulationRequest.findOne({ matchId: 'demo', requestId }).lean()).toBeNull();
    expect(await Ball.countDocuments({ matchId: 'demo' })).toBe(0);

    const retried = await simulateNextBall('demo', { delivery: ONE_RUN, requestId });
    expect(retried.ball.seq).toBe(1);
    expect(retried.replayed).toBeFalsy();
    expect(await Ball.countDocuments({ matchId: 'demo' })).toBe(1);
  });

  it('enforces admin auth, validates requestId, and reports not_found/pending/committed statuses', async () => {
    const adminToken = await getAdminToken();
    const fanToken = await getFanToken();

    const unauth = await request(app).get('/api/matches/demo/simulate/req-check-001');
    expect(unauth.status).toBe(401);

    const forbidden = await request(app)
      .get('/api/matches/demo/simulate/req-check-001')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(forbidden.status).toBe(403);

    const badId = await request(app)
      .get('/api/matches/demo/simulate/bad%20id!')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(badId.status).toBe(400);

    const conflict = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', 'req-header')
      .send({ requestId: 'req-body' });
    expect(conflict.status).toBe(400);

    const missing = await request(app)
      .get('/api/matches/demo/simulate/req-unknown-001')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(missing.status).toBe(200);
    expect(missing.body.status).toBe('not_found');

    // Verify 'pending' status while a simulation request is in flight
    const entered = createDeferred();
    const release = createDeferred();
    const inFlightId = 'req-inflight-001';
    const simPromise = simulateNextBall('demo', {
      delivery: ONE_RUN,
      requestId: inFlightId,
      injectAfterBallInsert: async () => {
        entered.resolve();
        await release.promise;
      },
    });

    await entered.promise;
    const pendingRes = await request(app)
      .get(`/api/matches/demo/simulate/${inFlightId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(pendingRes.status).toBe(200);
    expect(pendingRes.body.status).toBe('pending');

    release.resolve();
    await simPromise;

    const committedRes = await request(app)
      .get(`/api/matches/demo/simulate/${inFlightId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(committedRes.status).toBe(200);
    expect(committedRes.body.status).toBe('committed');
    expect(committedRes.body.ball.seq).toBe(1);
  });

  it('retains committed SimulationRequest records durably beyond 24 hours and drops legacy TTL indexes', async () => {
    // Schema must not declare any TTL index
    const schemaIndexes = SimulationRequest.schema.indexes();
    const hasSchemaTtl = schemaIndexes.some(
      ([, opts]) => opts && typeof opts === 'object' && 'expireAfterSeconds' in opts
    );
    expect(hasSchemaTtl).toBe(false);

    // Simulate a legacy 24h TTL index left over from an older deployment and verify migration drops it
    await SimulationRequest.collection.createIndex(
      { createdAt: 1 },
      { name: 'createdAt_1', expireAfterSeconds: 24 * 60 * 60 }
    );
    const indexesBefore = await SimulationRequest.collection.indexes();
    expect(indexesBefore.some((i) => i.expireAfterSeconds !== undefined)).toBe(true);

    await ensureDurableSimulationRequestIndexes();
    const indexesAfter = await SimulationRequest.collection.indexes();
    expect(indexesAfter.some((i) => i.expireAfterSeconds !== undefined)).toBe(false);
    expect(indexesAfter.some((i) => i.unique && i.key.matchId === 1 && i.key.requestId === 1)).toBe(
      true
    );

    // Commit a request, backdate it 48 hours, and verify both GET and POST still deduplicate
    const adminToken = await getAdminToken();
    const requestId = 'req-durable-48h';
    const first = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', requestId)
      .send({ requestId });
    expect(first.status).toBe(200);
    expect(first.body.ball.seq).toBe(1);

    await SimulationRequest.updateOne(
      { matchId: 'demo', requestId },
      { $set: { createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000) } }
    );

    const status = await request(app)
      .get(`/api/matches/demo/simulate/${requestId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(status.status).toBe(200);
    expect(status.body.status).toBe('committed');
    expect(status.body.ball.seq).toBe(1);

    const retry = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', requestId)
      .send({ requestId });
    expect(retry.status).toBe(200);
    expect(retry.body.replayed).toBe(true);
    expect(retry.body.ball.seq).toBe(1);
    expect(await Ball.countDocuments({ matchId: 'demo' })).toBe(1);
  });

  it('never returns another worker ball on UnknownTransactionCommitResult when SimulationRequest receipt is missing', async () => {
    await demoSimulator.release();
    const lease1 = await acquireLease('demo', 'worker-a', 5000);
    expect(lease1).not.toBeNull();
    const token1 = lease1!.fencingToken;

    const sixRunDelivery: DeliveryInput = {
      batterRuns: 6,
      extraRuns: 0,
      extraType: 'none',
      wicket: false,
      wicketKind: null,
    };

    // Negative case: Worker A aborts txA, lease1 expires, separate Worker B commits req-B at seq=1,
    // then Worker A receives UnknownTransactionCommitResult. Worker A MUST NOT return req-B's ball.
    await expect(
      simulateNextBall('demo', {
        delivery: ONE_RUN,
        requestId: 'req-worker-a',
        lease: { ownerId: lease1!.ownerId, fencingToken: token1 },
        commitFn: async (session) => {
          await session.abortTransaction();
          const expireResult = await SimulatorLease.updateOne(
            { _id: 'demo', ownerId: lease1!.ownerId, fencingToken: token1 },
            { $set: { expiresAt: new Date(Date.now() - 1000) } }
          );
          expect(expireResult.modifiedCount).toBe(1);
          const lease2 = await acquireLease('demo', 'worker-b', 5000);
          expect(lease2?.fencingToken).toBe(token1 + 1);
          // Use executeBallTransaction directly to simulate a separate Worker B process
          // (bypassing the single-process withMatchLock already held by Worker A).
          await executeBallTransaction('demo', {
            delivery: sixRunDelivery,
            requestId: 'req-worker-b',
            lease: { ownerId: lease2!.ownerId, fencingToken: lease2!.fencingToken },
          });
          const err = new Error('Unknown commit result') as Error & { errorLabels?: string[] };
          err.errorLabels = ['UnknownTransactionCommitResult'];
          throw err;
        },
      })
    ).rejects.toThrow('Unknown commit result');

    expect(
      await SimulationRequest.findOne({ matchId: 'demo', requestId: 'req-worker-a' }).lean()
    ).toBeNull();
    const reqBReceipt = await SimulationRequest.findOne({
      matchId: 'demo',
      requestId: 'req-worker-b',
    }).lean();
    expect(reqBReceipt?.ballSeq).toBe(1);
    expect(reqBReceipt?.ball.batterRuns).toBe(6);

    // Safe retry of req-worker-a on active Worker B commits seq=2 (not duplicating or aliasing seq=1)
    const activeLease = await acquireLease('demo', 'worker-b', 5000);
    const retryA = await simulateNextBall('demo', {
      delivery: ONE_RUN,
      requestId: 'req-worker-a',
      lease: { ownerId: activeLease!.ownerId, fencingToken: activeLease!.fencingToken },
    });
    expect(retryA.ball.seq).toBe(2);
    expect(retryA.ball.batterRuns).toBe(1);
    expect(retryA.replayed).toBeFalsy();

    // Positive case: when req-worker-c actually committed before UnknownTransactionCommitResult,
    // receipt verification returns req-worker-c's exact committed ball.
    const positiveRes = await simulateNextBall('demo', {
      delivery: ONE_RUN,
      requestId: 'req-worker-c',
      lease: { ownerId: activeLease!.ownerId, fencingToken: activeLease!.fencingToken },
      commitFn: async (session) => {
        await session.commitTransaction();
        const err = new Error('Unknown commit result after commit') as Error & {
          errorLabels?: string[];
        };
        err.errorLabels = ['UnknownTransactionCommitResult'];
        throw err;
      },
    });
    expect(positiveRes.ball.seq).toBe(3);
    expect(await Ball.countDocuments({ matchId: 'demo' })).toBe(3);
  });

  it('re-checks committed receipt when active count drops to zero during status lookup instead of returning not_found', async () => {
    const simPaused = createDeferred();
    const allowSimCommit = createDeferred();
    const afterFirstReceiptLookup = createDeferred();
    const allowStatusContinue = createDeferred();

    const requestId = 'req-race-commit-001';
    const simPromise = simulateNextBall('demo', {
      delivery: ONE_RUN,
      requestId,
      injectAfterBallInsert: async () => {
        simPaused.resolve();
        await allowSimCommit.promise;
      },
    });
    await simPaused.promise;

    const origFindOne = SimulationRequest.findOne.bind(SimulationRequest);
    const origMatchFindById = Match.findById.bind(Match);
    let findOneCalls = 0;
    let pausedMatchLookup = false;

    const findOneSpy = vi
      .spyOn(SimulationRequest, 'findOne')
      .mockImplementation(((filter: unknown, ...rest: unknown[]) => {
        findOneCalls += 1;
        return (origFindOne as (...a: unknown[]) => ReturnType<typeof origFindOne>)(filter, ...rest);
      }) as typeof SimulationRequest.findOne);

    const matchFindSpy = vi
      .spyOn(Match, 'findById')
      .mockImplementation(((id: unknown) => {
        const query = origMatchFindById(id as string);
        if (!pausedMatchLookup) {
          pausedMatchLookup = true;
          const origLean = query.lean.bind(query);
          query.lean = (async () => {
            afterFirstReceiptLookup.resolve();
            await allowStatusContinue.promise;
            return origLean();
          }) as unknown as typeof query.lean;
        }
        return query;
      }) as typeof Match.findById);

    try {
      const statusPromise = getSimulationRequestStatus('demo', requestId);
      // Initial findCommittedSimulationRequest has returned null; now Match.findById is paused
      await afterFirstReceiptLookup.promise;
      expect(findOneCalls).toBe(1);

      // Commit the simulation and drop activeSimulationRequests to 0 before status lookup resumes
      allowSimCommit.resolve();
      await simPromise;

      allowStatusContinue.resolve();
      const status = await statusPromise;

      expect(findOneCalls).toBe(2);
      expect(status?.status).toBe('committed');
      if (status?.status === 'committed') {
        expect(status.ball.seq).toBe(1);
        expect(status.match.seq).toBe(1);
      }

      // While an operation is still active, return 'pending' after the single initial lookup
      const activePaused = createDeferred();
      const allowActiveFinish = createDeferred();
      const activeSimPromise = simulateNextBall('demo', {
        delivery: ONE_RUN,
        requestId: 'req-still-active',
        injectAfterBallInsert: async () => {
          activePaused.resolve();
          await allowActiveFinish.promise;
        },
      });
      await activePaused.promise;

      try {
        findOneCalls = 0;
        const pendingStatus = await getSimulationRequestStatus('demo', 'req-still-active');
        expect(pendingStatus?.status).toBe('pending');
        expect(findOneCalls).toBe(1);
      } finally {
        allowActiveFinish.resolve();
        await activeSimPromise;
      }

      // For a truly missing request with zero active operations, re-check and return 'not_found'
      findOneCalls = 0;
      const missingStatus = await getSimulationRequestStatus('demo', 'req-never-existed');
      expect(missingStatus?.status).toBe('not_found');
      expect(findOneCalls).toBe(2);
    } finally {
      findOneSpy.mockRestore();
      matchFindSpy.mockRestore();
    }
  });

  it('rejects dot-segment requestIds "." and ".." while accepting valid dotted IDs like "req.1"', async () => {
    const adminToken = await getAdminToken();

    for (const badId of ['.', '..']) {
      const headerRes = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Idempotency-Key', badId)
        .send({});
      expect(headerRes.status).toBe(400);

      const bodyRes = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ requestId: badId });
      expect(bodyRes.status).toBe(400);

      const encoded = badId === '.' ? '%2e' : '%2e%2e';
      const getRes = await request(app)
        .get(`/api/matches/demo/simulate/${encoded}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(getRes.status).toBe(400);
    }

    expect(await Ball.countDocuments({ matchId: 'demo' })).toBe(0);

    const validPost = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', 'req.1')
      .send({ requestId: 'req.1' });
    expect(validPost.status).toBe(200);
    expect(validPost.body.requestId).toBe('req.1');
    expect(validPost.body.ball.seq).toBe(1);

    const validGet = await request(app)
      .get('/api/matches/demo/simulate/req.1')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(validGet.status).toBe(200);
    expect(validGet.body.status).toBe('committed');
    expect(validGet.body.ball.seq).toBe(1);
  });
});

describe('Finding 2: WebSocket replay timeout & socket-close cancellation', () => {
  it('closes with 1011 and skips DB queries when beforeReplayQuery stalls past replayTimeoutMs', async () => {
    const stalledHook = createDeferred();
    let wentLive = false;
    const findByIdSpy = vi.spyOn(Match, 'findById');
    const ballFindSpy = vi.spyOn(Ball, 'find');

    const hub = new MatchHub({
      replayTimeoutMs: 60,
      beforeReplayQuery: () => stalledHook.promise,
      onClientLive: () => {
        wentLive = true;
      },
    });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      const closed = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Expected replay timeout close')), 2000);
        ws.on('close', (code, reason) => {
          clearTimeout(timer);
          resolve({ code, reason: reason.toString() });
        });
      });

      expect(closed.code).toBe(1011);
      expect(closed.reason).toContain('Replay timeout');
      expect(wentLive).toBe(false);
      expect(hub.getConnectedCount('demo')).toBe(0);
      expect(findByIdSpy).not.toHaveBeenCalled();
      expect(ballFindSpy).not.toHaveBeenCalled();

      // Resolving the stalled hook late must not trigger DB queries or errors
      stalledHook.resolve();
      await new Promise((r) => setTimeout(r, 40));
      expect(findByIdSpy).not.toHaveBeenCalled();
      expect(ballFindSpy).not.toHaveBeenCalled();
    } finally {
      findByIdSpy.mockRestore();
      ballFindSpy.mockRestore();
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('aborts replay immediately on client close without starting Match or Ball queries', async () => {
    const entered = createDeferred();
    const stalledHook = createDeferred();
    const findByIdSpy = vi.spyOn(Match, 'findById');
    const ballFindSpy = vi.spyOn(Ball, 'find');

    const hub = new MatchHub({
      replayTimeoutMs: 5000,
      beforeReplayQuery: async () => {
        entered.resolve();
        await stalledHook.promise;
      },
    });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      ws.on('error', () => {});
      await Promise.all([
        entered.promise,
        new Promise<void>((resolve) => {
          if (ws.readyState === WebSocket.OPEN) {
            resolve();
          } else {
            ws.once('open', () => resolve());
          }
        }),
      ]);
      ws.close();
      await new Promise((r) => setTimeout(r, 50));

      expect(hub.getConnectedCount('demo')).toBe(0);
      expect(findByIdSpy).not.toHaveBeenCalled();
      expect(ballFindSpy).not.toHaveBeenCalled();

      stalledHook.resolve();
      await new Promise((r) => setTimeout(r, 40));
      expect(findByIdSpy).not.toHaveBeenCalled();
      expect(ballFindSpy).not.toHaveBeenCalled();
    } finally {
      findByIdSpy.mockRestore();
      ballFindSpy.mockRestore();
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('aborts stalled final snapshot hook and query on timeout without going LIVE', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });
    const hookEntered = createDeferred();
    const hookGate = createDeferred();
    const replayEntered = createDeferred();
    const replayGate = createDeferred();
    let wentLive = false;

    const origFindById = Match.findById.bind(Match);
    let findCalls = 0;
    const findSpy = vi.spyOn(Match, 'findById').mockImplementation(((id: unknown) => {
      findCalls += 1;
      return origFindById(id as string);
    }) as typeof Match.findById);

    const hub = new MatchHub({
      replayTimeoutMs: 120,
      beforeReplayQuery: async () => {
        replayEntered.resolve();
        await replayGate.promise;
      },
      beforeFinalSnapshotQuery: async () => {
        hookEntered.resolve();
        await hookGate.promise;
      },
      onClientLive: () => {
        wentLive = true;
      },
    });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      const closePromise = new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Expected timeout close')), 2000);
        ws.on('close', (code) => {
          clearTimeout(timer);
          resolve(code);
        });
      });

      await replayEntered.promise;
      const snap = serializeMatch((await origFindById('demo').lean())!);
      hub.broadcast('demo', { type: 'score', matchId: 'demo', seq: 1, match: snap });
      replayGate.resolve();

      await hookEntered.promise;
      const callsBeforeTimeout = findCalls;
      expect(await closePromise).toBe(1011);
      expect(wentLive).toBe(false);
      expect(hub.getConnectedCount('demo')).toBe(0);

      hookGate.resolve();
      await new Promise((r) => setTimeout(r, 40));
      expect(findCalls).toBe(callsBeforeTimeout);
    } finally {
      findSpy.mockRestore();
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('aborts stalled Match.findById during handoff without waiting for the query to settle', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });
    const replayEntered = createDeferred();
    const replayGate = createDeferred();
    const stalledDoc = createDeferred<unknown>();
    const queryEntered = createDeferred();
    let wentLive = false;

    const origFindById = Match.findById.bind(Match);
    let findCalls = 0;
    const findSpy = vi.spyOn(Match, 'findById').mockImplementation(((id: unknown) => {
      findCalls += 1;
      const q = origFindById(id as string);
      if (findCalls === 2) {
        q.lean = (() => {
          queryEntered.resolve();
          return stalledDoc.promise;
        }) as unknown as typeof q.lean;
      }
      return q;
    }) as typeof Match.findById);

    const hub = new MatchHub({
      replayTimeoutMs: 120,
      beforeReplayQuery: async () => {
        replayEntered.resolve();
        await replayGate.promise;
      },
      onClientLive: () => {
        wentLive = true;
      },
    });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      const closePromise = new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Expected timeout close')), 2000);
        ws.on('close', (code) => {
          clearTimeout(timer);
          resolve(code);
        });
      });

      await replayEntered.promise;
      const snap = serializeMatch((await origFindById('demo').lean())!);
      hub.broadcast('demo', { type: 'score', matchId: 'demo', seq: 1, match: snap });
      replayGate.resolve();

      await queryEntered.promise;
      expect(await closePromise).toBe(1011);
      expect(wentLive).toBe(false);
      expect(hub.getConnectedCount('demo')).toBe(0);

      // Late rejection from abandoned query must not crash or trigger unhandledRejection
      stalledDoc.reject(new Error('Late stalled query failure'));
      await new Promise((r) => setTimeout(r, 40));
    } finally {
      findSpy.mockRestore();
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('cleans up replay guard listener and timer after healthy transition to LIVE', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });
    const replayEntered = createDeferred();
    const replayGate = createDeferred();
    const wentLive = createDeferred();

    const hub = new MatchHub({
      replayTimeoutMs: 80,
      beforeReplayQuery: async () => {
        replayEntered.resolve();
        await replayGate.promise;
      },
      onClientLive: () => wentLive.resolve(),
    });
    const server = http.createServer(app);
    const wss = hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      await replayEntered.promise;
      const [serverSocket] = [...wss.clients];
      const listenersDuringReplay = serverSocket.listenerCount('close');

      replayGate.resolve();
      await wentLive.promise;
      // Allow handleConnection's finally block to execute guard.cleanup()
      await new Promise((r) => setImmediate(r));

      // Replay guard's once('close') listener must be removed after going LIVE
      expect(serverSocket.listenerCount('close')).toBe(listenersDuringReplay - 1);

      // Stay open past replayTimeoutMs to prove the timeout timer was cleared
      await new Promise((r) => setTimeout(r, 140));
      expect(ws.readyState).toBe(WebSocket.OPEN);
      ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('closes with 1011, removes client from room, and stops buffering when replay times out mid-batch', async () => {
    for (let i = 0; i < 5; i++) {
      await simulateNextBall('demo', { delivery: ONE_RUN });
    }

    let wentLive = false;
    const hub = new MatchHub({
      batchSize: 5,
      replayTimeoutMs: 5000,
      onClientLive: () => {
        wentLive = true;
      },
    });
    const server = http.createServer(app);
    const wss = hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    const realDateNow = Date.now;
    let clockOffsetMs = 0;
    const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => realDateNow() + clockOffsetMs);
    let sentBallCount = 0;

    wss.on('connection', (serverSocket) => {
      const origSend = serverSocket.send.bind(serverSocket);
      serverSocket.send = ((data: unknown, ...args: unknown[]) => {
        const result = (origSend as (...a: unknown[]) => unknown)(data, ...args);
        if (typeof data === 'string' && data.includes('"type":"ball"')) {
          sentBallCount += 1;
          // Force replay deadline expiry right after sending the 2nd ball of the 5-ball batch
          if (sentBallCount === 2) {
            clockOffsetMs = 6000;
          }
        }
        return result;
      }) as typeof serverSocket.send;
    });

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      const receivedBalls: number[] = [];
      ws.on('message', (data) => {
        const parsed = JSON.parse(data.toString()) as { type: string; seq?: number };
        if (parsed.type === 'ball' && typeof parsed.seq === 'number') {
          receivedBalls.push(parsed.seq);
        }
      });

      const closed = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Expected mid-batch timeout close')), 2000);
        ws.on('close', (code, reason) => {
          clearTimeout(timer);
          resolve({ code, reason: reason.toString() });
        });
      });

      expect(closed.code).toBe(1011);
      expect(closed.reason).toContain('Replay timeout');
      expect(receivedBalls.length).toBeLessThan(5);
      expect(sentBallCount).toBe(2);
      expect(wentLive).toBe(false);
      expect(hub.getConnectedCount('demo')).toBe(0);
      expect(hub.getMatchClientStates('demo')).toEqual([]);

      // Broadcasting after timeout must not re-add or buffer messages for the abandoned client
      hub.broadcast('demo', {
        type: 'chat',
        matchId: 'demo',
        id: 'post-timeout',
        userId: 'u1',
        userName: 'Fan',
        text: 'After timeout',
        createdAt: new Date().toISOString(),
      });
      expect(hub.getConnectedCount('demo')).toBe(0);
      expect(hub.getMatchClientStates('demo')).toEqual([]);
    } finally {
      dateNowSpy.mockRestore();
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('prevents an old socket close callback from deleting a replacement room', async () => {
    let liveCount = 0;
    const firstLive = createDeferred();
    const secondLive = createDeferred();
    const hub = new MatchHub({
      onClientLive: () => {
        liveCount += 1;
        if (liveCount === 1) firstLive.resolve();
        if (liveCount === 2) secondLive.resolve();
      },
    });
    const server = http.createServer(app);
    const wss = hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      const wsA = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      await firstLive.promise;
      const [serverSocketA] = [...wss.clients];
      const serverSocketAClosed = createDeferred();
      serverSocketA.once('close', () => serverSocketAClosed.resolve());

      // Defer serverSocketA.close so its close callback runs AFTER replacement room2 is created
      const origCloseA = serverSocketA.close.bind(serverSocketA);
      let triggerDelayedCloseA!: () => void;
      serverSocketA.close = (() => {
        triggerDelayedCloseA = () => origCloseA();
      }) as typeof serverSocketA.close;

      // Removes old room1 from hub.rooms while serverSocketA is still open
      hub.closeMatchClients('demo');
      expect(hub.getConnectedCount('demo')).toBe(0);

      // Connect Client B -> creates replacement room2 for 'demo'
      const wsB = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      const receivedByB = createDeferred<string>();
      wsB.on('message', (data) => {
        const parsed = JSON.parse(data.toString()) as { type: string; text?: string };
        if (parsed.type === 'chat' && parsed.text) {
          receivedByB.resolve(parsed.text);
        }
      });
      await secondLive.promise;
      expect(hub.getConnectedCount('demo')).toBe(1);

      // Now fire Client A's delayed close callback; replacement room2 MUST remain intact
      triggerDelayedCloseA();
      await serverSocketAClosed.promise;
      expect(hub.getConnectedCount('demo')).toBe(1);

      hub.broadcast('demo', {
        type: 'chat',
        matchId: 'demo',
        id: 'room2-msg',
        userId: 'u1',
        userName: 'Fan',
        text: 'Hello replacement room',
        createdAt: new Date().toISOString(),
      });
      expect(await receivedByB.promise).toBe('Hello replacement room');

      wsB.close();
      wsA.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('rejects stepOutcome, closes with 1011, and cleans up room/listeners when onClientLive throws during convergeAndGoLive', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });
    const replayEntered = createDeferred();
    const replayGate = createDeferred();
    let finalSnapshotHookCalls = 0;
    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const hub = new MatchHub({
      replayTimeoutMs: 5000,
      beforeReplayQuery: async () => {
        replayEntered.resolve();
        await replayGate.promise;
      },
      beforeFinalSnapshotQuery: async () => {
        finalSnapshotHookCalls += 1;
        if (finalSnapshotHookCalls === 2) {
          // Advance Match in DB right before stepOutcome's Match.findById so fulfillment
          // reaches finalMatch.seq >= client.lastSentSeq and invokes onClientLive inside .then().
          await Match.updateOne({ _id: 'demo' }, { $set: { seq: 2 } });
        }
      },
      onClientLive: () => {
        throw new Error('onClientLive failure');
      },
    });
    const server = http.createServer(app);
    const wss = hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      const closedPromise = new Promise<{ code: number; reason: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Expected 1011 close when onClientLive throws')), 2000);
        ws.on('close', (code, reason) => {
          clearTimeout(timer);
          resolve({ code, reason: reason.toString() });
        });
      });

      await replayEntered.promise;
      const [serverSocket] = [...wss.clients];
      const listenersDuringReplay = serverSocket.listenerCount('close');
      const baseSnap = serializeMatch((await Match.findById('demo').lean())!);
      // Buffer seq 2 while replay only sees seq 1 so flushBufferAndGoLive enters convergeAndGoLive
      hub.broadcast('demo', {
        type: 'ball',
        matchId: 'demo',
        seq: 2,
        cycle: baseSnap.cycle,
        innings: 1,
        over: 1,
        ballInOver: 2,
        batter: baseSnap.striker,
        bowler: baseSnap.bowler,
        batterRuns: 1,
        extraRuns: 0,
        extraType: 'none',
        wicket: false,
        wicketKind: null,
        legal: true,
        commentary: null,
        timestamp: new Date().toISOString(),
      });
      replayGate.resolve();

      const closed = await closedPromise;
      await new Promise((r) => setImmediate(r));

      expect(finalSnapshotHookCalls).toBe(2);
      expect(closed.code).toBe(1011);
      expect(closed.reason).toBe('Internal replay error');
      expect(hub.getConnectedCount('demo')).toBe(0);
      expect(hub.getMatchClientStates('demo')).toEqual([]);
      expect(serverSocket.listenerCount('close')).toBe(listenersDuringReplay - 1);
      expect(unhandledRejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
      errorSpy.mockRestore();
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('transitions cleanly to LIVE and cleans up listeners via convergeAndGoLive stepOutcome on success', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });
    const replayEntered = createDeferred();
    const replayGate = createDeferred();
    const liveCalledWith: string[] = [];
    const wentLive = createDeferred();
    let finalSnapshotHookCalls = 0;

    const hub = new MatchHub({
      replayTimeoutMs: 5000,
      beforeReplayQuery: async () => {
        replayEntered.resolve();
        await replayGate.promise;
      },
      beforeFinalSnapshotQuery: async () => {
        finalSnapshotHookCalls += 1;
        if (finalSnapshotHookCalls === 2) {
          await Match.updateOne({ _id: 'demo' }, { $set: { seq: 2 } });
        }
      },
      onClientLive: (matchId) => {
        liveCalledWith.push(matchId);
        wentLive.resolve();
      },
    });
    const server = http.createServer(app);
    const wss = hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      const liveMsgPromise = new Promise<{ type: string; seq: number }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Expected live message')), 2000);
        ws.on('message', (data) => {
          const parsed = JSON.parse(data.toString()) as { type: string; seq?: number };
          if (parsed.type === 'live') {
            clearTimeout(timer);
            resolve({ type: parsed.type, seq: parsed.seq ?? -1 });
          }
        });
      });
      const liveChatPromise = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Expected live chat message')), 2000);
        ws.on('message', (data) => {
          const parsed = JSON.parse(data.toString()) as { type: string; text?: string };
          if (parsed.type === 'chat' && parsed.text) {
            clearTimeout(timer);
            resolve(parsed.text);
          }
        });
      });

      await replayEntered.promise;
      const [serverSocket] = [...wss.clients];
      const listenersDuringReplay = serverSocket.listenerCount('close');
      const baseSnap = serializeMatch((await Match.findById('demo').lean())!);
      hub.broadcast('demo', {
        type: 'ball',
        matchId: 'demo',
        seq: 2,
        cycle: baseSnap.cycle,
        innings: 1,
        over: 1,
        ballInOver: 2,
        batter: baseSnap.striker,
        bowler: baseSnap.bowler,
        batterRuns: 1,
        extraRuns: 0,
        extraType: 'none',
        wicket: false,
        wicketKind: null,
        legal: true,
        commentary: null,
        timestamp: new Date().toISOString(),
      });
      replayGate.resolve();

      await wentLive.promise;
      await new Promise((r) => setImmediate(r));

      expect(finalSnapshotHookCalls).toBe(2);
      expect(await liveMsgPromise).toEqual({ type: 'live', seq: 2 });
      expect(liveCalledWith).toEqual(['demo']);
      expect(hub.getMatchClientStates('demo')).toEqual([{ state: 'LIVE', buffered: 0 }]);
      expect(serverSocket.listenerCount('close')).toBe(listenersDuringReplay - 1);

      hub.broadcast('demo', {
        type: 'chat',
        matchId: 'demo',
        id: 'after-step-outcome-live',
        userId: 'u1',
        userName: 'Fan',
        text: 'Live after converge',
        createdAt: new Date().toISOString(),
      });
      expect(await liveChatPromise).toBe('Live after converge');
      ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe('Finding 3: SimulationRequest unique index readiness on startup', () => {
  it('awaits SimulationRequest unique index initialization on a fresh database before seeding match data', async () => {
    await Match.deleteMany({});
    try {
      await SimulationRequest.collection.drop();
    } catch (err) {
      const mongoErr = err as { code?: number; codeName?: string };
      if (mongoErr?.code !== 26 && mongoErr?.codeName !== 'NamespaceNotFound') {
        throw err;
      }
    }

    const indexBuildStarted = createDeferred();
    const allowIndexBuild = createDeferred();
    const origCreateIndexes = SimulationRequest.createIndexes.bind(SimulationRequest);
    const createIndexesSpy = vi
      .spyOn(SimulationRequest, 'createIndexes')
      .mockImplementation(async (options) => {
        indexBuildStarted.resolve();
        await allowIndexBuild.promise;
        return origCreateIndexes(options);
      });

    try {
      let settled = false;
      const seedPromise = seedInitialData().then(() => {
        settled = true;
      });

      await indexBuildStarted.promise;
      await new Promise((r) => setImmediate(r));
      expect(settled).toBe(false);
      expect(await Match.findById('demo').lean()).toBeNull();

      allowIndexBuild.resolve();
      await seedPromise;

      expect(createIndexesSpy).toHaveBeenCalledTimes(1);
      const indexes = await SimulationRequest.collection.indexes();
      expect(indexes.some((i) => i.unique && i.key.matchId === 1 && i.key.requestId === 1)).toBe(
        true
      );
      expect(indexes.some((i) => i.expireAfterSeconds !== undefined)).toBe(false);
      expect(await Match.findById('demo').lean()).not.toBeNull();
    } finally {
      createIndexesSpy.mockRestore();
      await SimulationRequest.createIndexes();
    }
  });

  it('drops legacy TTL index and ensures the unique index on an existing database', async () => {
    const existingIndexes = await SimulationRequest.collection.indexes();
    const uniqueIdx = existingIndexes.find(
      (i) => i.unique && i.key.matchId === 1 && i.key.requestId === 1
    );
    if (uniqueIdx?.name) {
      await SimulationRequest.collection.dropIndex(uniqueIdx.name);
    }
    await SimulationRequest.collection.createIndex(
      { createdAt: 1 },
      { name: 'createdAt_1', expireAfterSeconds: 24 * 60 * 60 }
    );

    await seedInitialData();

    const indexesAfter = await SimulationRequest.collection.indexes();
    expect(indexesAfter.some((i) => i.expireAfterSeconds !== undefined)).toBe(false);
    expect(
      indexesAfter.some((i) => i.unique && i.key.matchId === 1 && i.key.requestId === 1)
    ).toBe(true);
  });

  it('fails startup rather than proceeding when SimulationRequest index initialization fails', async () => {
    await Match.deleteMany({});
    const createIndexesSpy = vi
      .spyOn(SimulationRequest, 'createIndexes')
      .mockRejectedValueOnce(new Error('Index build failed'));

    try {
      await expect(seedInitialData()).rejects.toThrow('Index build failed');
      expect(await Match.findById('demo').lean()).toBeNull();
    } finally {
      createIndexesSpy.mockRestore();
    }

    // Also verify real MongoDB unique index build failure on duplicate keys
    const existingIndexes = await SimulationRequest.collection.indexes();
    const uniqueIdx = existingIndexes.find(
      (i) => i.unique && i.key.matchId === 1 && i.key.requestId === 1
    );
    if (uniqueIdx?.name) {
      await SimulationRequest.collection.dropIndex(uniqueIdx.name);
    }

    const dupBall = {
      type: 'ball' as const,
      matchId: 'demo',
      seq: 1,
      cycle: 1,
      innings: 1 as const,
      over: 1,
      ballInOver: 1,
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      batterRuns: 1,
      extraRuns: 0,
      extraType: 'none' as const,
      wicket: false,
      wicketKind: null,
      legal: true,
      commentary: null,
      timestamp: new Date().toISOString(),
    };

    try {
      await SimulationRequest.collection.insertMany([
        { matchId: 'demo', requestId: 'dup-req', ballSeq: 1, ball: dupBall, createdAt: new Date() },
        { matchId: 'demo', requestId: 'dup-req', ballSeq: 1, ball: dupBall, createdAt: new Date() },
      ]);
      await expect(seedInitialData()).rejects.toThrow();
    } finally {
      await SimulationRequest.deleteMany({ matchId: 'demo', requestId: 'dup-req' });
      await SimulationRequest.createIndexes();
    }
  });

  it('handles concurrent legacy TTL index drops idempotently while propagating unrelated dropIndex errors', async () => {
    await SimulationRequest.collection.createIndex(
      { createdAt: 1 },
      { name: 'createdAt_1', expireAfterSeconds: 24 * 60 * 60 }
    );

    const bothRead = createDeferred();
    let reads = 0;
    const origIndexes = SimulationRequest.collection.indexes.bind(SimulationRequest.collection);
    const indexesSpy = vi
      .spyOn(SimulationRequest.collection, 'indexes')
      .mockImplementation(async (options) => {
        const result = await origIndexes(options);
        reads += 1;
        if (reads === 2) {
          bothRead.resolve();
        } else {
          await bothRead.promise;
        }
        return result;
      });

    const dropErrors: Array<{ code?: number; codeName?: string }> = [];
    const origDropIndex = SimulationRequest.collection.dropIndex.bind(SimulationRequest.collection);
    const dropIndexSpy = vi
      .spyOn(SimulationRequest.collection, 'dropIndex')
      .mockImplementation(async (indexName, options) => {
        try {
          return await origDropIndex(indexName, options);
        } catch (err) {
          const mongoErr = err as { code?: number; codeName?: string };
          dropErrors.push({ code: mongoErr?.code, codeName: mongoErr?.codeName });
          throw err;
        }
      });

    try {
      await expect(
        Promise.all([
          ensureDurableSimulationRequestIndexes(),
          ensureDurableSimulationRequestIndexes(),
        ])
      ).resolves.toEqual([undefined, undefined]);

      expect(dropIndexSpy).toHaveBeenCalledTimes(2);
      expect(dropIndexSpy).toHaveBeenNthCalledWith(1, 'createdAt_1');
      expect(dropIndexSpy).toHaveBeenNthCalledWith(2, 'createdAt_1');
      expect(
        dropErrors.some((e) => e.code === 27 || e.codeName === 'IndexNotFound')
      ).toBe(true);

      const indexesAfter = await origIndexes();
      expect(indexesAfter.some((i) => i.expireAfterSeconds !== undefined)).toBe(false);
      expect(
        indexesAfter.some((i) => i.unique && i.key.matchId === 1 && i.key.requestId === 1)
      ).toBe(true);

      // Recreate legacy TTL index and verify unrelated dropIndex errors still propagate
      indexesSpy.mockRestore();
      dropIndexSpy.mockRestore();

      await SimulationRequest.collection.createIndex(
        { createdAt: 1 },
        { name: 'createdAt_1', expireAfterSeconds: 24 * 60 * 60 }
      );
      const authErrorSpy = vi
        .spyOn(SimulationRequest.collection, 'dropIndex')
        .mockRejectedValueOnce(
          Object.assign(new Error('Not authorized to drop index'), {
            code: 13,
            codeName: 'Unauthorized',
          })
        );
      try {
        await expect(ensureDurableSimulationRequestIndexes()).rejects.toThrow(
          'Not authorized to drop index'
        );
      } finally {
        authErrorSpy.mockRestore();
      }
    } finally {
      indexesSpy.mockRestore();
      dropIndexSpy.mockRestore();
      await ensureDurableSimulationRequestIndexes();
    }
  });
});
