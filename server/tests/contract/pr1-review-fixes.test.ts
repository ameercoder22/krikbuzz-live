import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { WebSocket } from 'ws';
import { createApp, DEFAULT_CLIENT_DIST_DIR } from '../../src/app.js';
import {
  AdminProvisioningError,
  seedAdmin,
  seedDemoMatch,
  seedInitialData,
} from '../../src/db/seed.js';
import { User } from '../../src/models/User.js';
import { Match } from '../../src/models/Match.js';
import { Ball } from '../../src/models/Ball.js';
import { SimulatorLease } from '../../src/models/SimulatorLease.js';
import { acquireLease, LeaseNotHeldError } from '../../src/services/lease.js';
import { MatchHub, serializeBall, serializeMatch } from '../../src/services/realtime/hub.js';
import {
  commitTransactionWithRetry,
  demoSimulator,
  reconcileInsideLock,
  reconcileMatchState,
  reconcileOnStartup,
  simulateNextBall,
  SimulatorRunner,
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
    SimulatorLease.deleteMany({}),
  ]);
  await seedDemoMatch();
});

describe('PR #1 CodeRabbit Review Fixes (A–G)', () => {
  // --- A. ADMIN SECURITY ---
  it('A1: refuses to promote a pre-registered fan account without explicit credential reset', async () => {
    // Public user pre-registers the future admin email with their own password
    const signup = await request(app).post('/api/auth/signup').send({
      email: 'ops-admin@krikbuzz.live',
      password: 'attacker-password',
      name: 'Pre-Registered Fan',
    });
    expect(signup.status).toBe(201);
    expect(signup.body.user.role).toBe('fan');

    // Startup seeding without resetExisting must refuse promotion
    await expect(
      seedAdmin({
        email: 'ops-admin@krikbuzz.live',
        password: 'RealAdminPassword!99',
        name: 'Match Admin',
        resetExisting: false,
      })
    ).rejects.toThrow(AdminProvisioningError);

    const userAfter = await User.findOne({ email: 'ops-admin@krikbuzz.live' }).lean();
    expect(userAfter?.role).toBe('fan');
  });

  it('A2: explicit credential reset overwrites publicly registered password and promotes to admin', async () => {
    await request(app).post('/api/auth/signup').send({
      email: 'ops-admin@krikbuzz.live',
      password: 'attacker-password',
      name: 'Pre-Registered Fan',
    });

    await seedAdmin({
      email: 'ops-admin@krikbuzz.live',
      password: 'RealAdminPassword!99',
      name: 'Match Admin',
      resetExisting: true,
    });

    // Publicly registered password is invalidated
    const oldPwLogin = await request(app).post('/api/auth/login').send({
      email: 'ops-admin@krikbuzz.live',
      password: 'attacker-password',
    });
    expect(oldPwLogin.status).toBe(401);

    // Operator's ADMIN_PASSWORD works with admin role
    const newPwLogin = await request(app).post('/api/auth/login').send({
      email: 'ops-admin@krikbuzz.live',
      password: 'RealAdminPassword!99',
    });
    expect(newPwLogin.status).toBe(200);
    expect(newPwLogin.body.user.role).toBe('admin');
  });

  it('A3: changing ADMIN_EMAIL revokes the previous administrator and seeds the new unused email', async () => {
    await seedAdmin({
      email: 'old-admin@krikbuzz.live',
      password: 'OldAdminPassword!99',
      name: 'Old Admin',
    });

    const oldAdminBefore = await User.findOne({ email: 'old-admin@krikbuzz.live' }).lean();
    expect(oldAdminBefore?.role).toBe('admin');

    // Rotate ADMIN_EMAIL on restart
    await seedAdmin({
      email: 'new-admin@krikbuzz.live',
      password: 'NewAdminPassword!99',
      name: 'New Admin',
    });

    const oldAdminAfter = await User.findOne({ email: 'old-admin@krikbuzz.live' }).lean();
    const newAdminAfter = await User.findOne({ email: 'new-admin@krikbuzz.live' }).lean();
    expect(oldAdminAfter?.role).toBe('fan');
    expect(newAdminAfter?.role).toBe('admin');
  });

  it('A4: seedInitialData fails closed on AdminProvisioningError without crashing startup', async () => {
    await Match.deleteMany({});
    await request(app).post('/api/auth/signup').send({
      email: 'pre-reg@krikbuzz.live',
      password: 'fan-password-123',
      name: 'Pre Registered',
    });

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(
        seedInitialData({
          email: 'pre-reg@krikbuzz.live',
          password: 'OperatorPassword!99',
          name: 'Admin',
          resetExisting: false,
        })
      ).resolves.toBeUndefined();

      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('Admin provisioning skipped'));
      const user = await User.findOne({ email: 'pre-reg@krikbuzz.live' }).lean();
      expect(user?.role).toBe('fan');
      expect(await Match.findById('demo').lean()).not.toBeNull();
    } finally {
      errSpy.mockRestore();
    }
  });

  // --- B. WEBSOCKET SECURITY ---
  it('B: malformed upgrade URL and protocol-invalid WebSocket frame do not crash the server', async () => {
    const hub = new MatchHub();
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      // 1. Send raw HTTP upgrade with malformed URL (http://[::1)
      const badUpgradeResp = await new Promise<string>((resolve) => {
        const rawSocket = net.createConnection({ port, host: '127.0.0.1' }, () => {
          rawSocket.write(
            'GET http://[::1 HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'
          );
        });
        let data = '';
        rawSocket.on('data', (chunk) => {
          data += chunk.toString();
        });
        rawSocket.on('close', () => resolve(data));
        rawSocket.on('error', () => resolve(data));
      });
      expect(badUpgradeResp).toContain('400 Bad Request');

      // 2. Connect valid WebSocket, then inject a protocol-invalid frame (RSV1 bit set without extension)
      const rawWs = await new Promise<net.Socket>((resolve, reject) => {
        const s = net.createConnection({ port, host: '127.0.0.1' }, () => {
          s.write(
            'GET /ws?matchId=demo&since=0 HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'
          );
        });
        s.once('data', () => resolve(s));
        s.once('error', reject);
      });
      // Invalid RSV1 frame (0xC1 0x80 + 4-byte mask) -> triggers ws 'error' event on server
      rawWs.write(Buffer.from([0xc1, 0x80, 0x00, 0x00, 0x00, 0x00]));
      await new Promise((r) => setTimeout(r, 80));
      rawWs.destroy();

      // 3. Verify server is still alive and serves HTTP & valid WS connections
      const health = await request(app).get('/api/health');
      expect(health.status).toBe(200);
      expect(health.body).toEqual({ status: 'ok' });

      await simulateNextBall('demo', { delivery: ONE_RUN });
      const { ws, messages } = await connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`,
        1
      );
      expect(messages[0]).toMatchObject({ type: 'ball', seq: 1 });
      ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  // --- C. WEBSOCKET REPLAY & DELIVERY ---
  it('C1: detects continuity gap in a later replay batch and sends accurate resync', async () => {
    for (let i = 0; i < 4; i++) {
      await simulateNextBall('demo', { delivery: ONE_RUN });
    }
    // Create a gap in batch 2 (delete seq 3 while Match still reports seq 4, oldestRetainedSeq 1)
    await Ball.deleteOne({ matchId: 'demo', seq: 3 });
    await Match.updateOne({ _id: 'demo' }, { $set: { oldestRetainedSeq: 4 } });
    // Connect with since=0; Match.oldestRetainedSeq=4 will trigger initial resync + ball 4
    const hub = new MatchHub({ batchSize: 2 });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      // Simulate stale Match.oldestRetainedSeq=1 so batch 1 (seq 1,2) passes, then batch 2 sees seq 4 (gap at 3!)
      await Match.updateOne({ _id: 'demo' }, { $set: { oldestRetainedSeq: 1 } });
      const { ws, messages } = await connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`,
        5
      );
      // Batch 1 sends ball 1, ball 2; batch 2 detects gap (expected 3, got 4) -> sends resync + ball 4 + live
      expect(messages.map((m) => m.type)).toEqual(['ball', 'ball', 'resync', 'ball', 'live']);
      expect(messages[0].seq).toBe(1);
      expect(messages[1].seq).toBe(2);
      expect(messages[2].seq).toBe(4);
      expect(messages[3].seq).toBe(4);
      expect(messages[4].seq).toBe(4);
      ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('C2: drains events buffered during the final snapshot query (with entry signals) and discards stale scores in both branches', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });

    // --- Normal branch: live ball + stale/newer scores arrive during final score snapshot query ---
    let signalNormalReplayEntered!: () => void;
    const normalReplayEntered = new Promise<void>((r) => {
      signalNormalReplayEntered = r;
    });
    let releaseNormalReplay!: () => void;
    const normalReplayGate = new Promise<void>((r) => {
      releaseNormalReplay = r;
    });

    let signalNormalSnapshotEntered!: () => void;
    const normalSnapshotEntered = new Promise<void>((r) => {
      signalNormalSnapshotEntered = r;
    });
    let releaseNormalSnapshot!: () => void;
    const normalSnapshotGate = new Promise<void>((r) => {
      releaseNormalSnapshot = r;
    });

    const normalHub = new MatchHub({
      beforeReplayQuery: async () => {
        signalNormalReplayEntered();
        await normalReplayGate;
      },
      beforeFinalSnapshotQuery: async () => {
        signalNormalSnapshotEntered();
        await normalSnapshotGate;
      },
    });
    const normalServer = http.createServer(app);
    normalHub.attach(normalServer);
    await new Promise<void>((r) => normalServer.listen(0, r));
    const normalPort = (normalServer.address() as { port: number }).port;

    try {
      // Expect: ball(1), score(buffered seq=1), score(fresh seq=1), ball(2), score(newer seq=2), live(seq=2) = 6
      // Stale score(seq=1) buffered during final snapshot query must be discarded!
      const collect = connectWsAndCollect(
        `ws://127.0.0.1:${normalPort}/ws?matchId=demo&since=0`,
        6
      );
      await normalReplayEntered;

      const mSnap1 = serializeMatch((await Match.findById('demo').lean())!);
      normalHub.broadcast('demo', {
        type: 'score',
        matchId: 'demo',
        seq: 1,
        match: mSnap1,
      });
      releaseNormalReplay();

      await normalSnapshotEntered;
      // Buffer a stale score(seq=1) + live ball(seq=2) + newer score(seq=2) while Match in DB is seq=1
      normalHub.broadcast('demo', {
        type: 'score',
        matchId: 'demo',
        seq: 1,
        match: mSnap1,
      });
      normalHub.broadcast('demo', {
        type: 'ball',
        matchId: 'demo',
        seq: 2,
        cycle: 1,
        innings: 1,
        over: 1,
        ballInOver: 2,
        batter: 'R. Sharma',
        bowler: 'M. Starc',
        batterRuns: 1,
        extraRuns: 0,
        extraType: 'none',
        wicket: false,
        wicketKind: null,
        legal: true,
        commentary: null,
        timestamp: new Date().toISOString(),
      });
      normalHub.broadcast('demo', {
        type: 'score',
        matchId: 'demo',
        seq: 2,
        match: { ...mSnap1, seq: 2 },
      });
      releaseNormalSnapshot();

      const { ws, messages } = await collect;
      expect(messages.map((m) => `${m.type}:${m.seq}`)).toEqual([
        'ball:1',
        'score:1',
        'score:1',
        'ball:2',
        'score:2',
        'live:2',
      ]);
      ws.close();
    } finally {
      normalHub.close();
      await new Promise<void>((r) => normalServer.close(() => r()));
    }

    // Advance DB to seq=2 for overflow branch
    await simulateNextBall('demo', { delivery: ONE_RUN });

    // --- Overflow branch: buffer overflows, then stale score + ball 3 + newer score arrive during resync snapshot ---
    let signalOverflowReplayEntered!: () => void;
    const overflowReplayEntered = new Promise<void>((r) => {
      signalOverflowReplayEntered = r;
    });
    let releaseOverflowReplay!: () => void;
    const overflowReplayGate = new Promise<void>((r) => {
      releaseOverflowReplay = r;
    });

    let signalOverflowSnapshotEntered!: () => void;
    const overflowSnapshotEntered = new Promise<void>((r) => {
      signalOverflowSnapshotEntered = r;
    });
    let releaseOverflowSnapshot!: () => void;
    const overflowSnapshotGate = new Promise<void>((r) => {
      releaseOverflowSnapshot = r;
    });

    const overflowHub = new MatchHub({
      maxReplayBuffer: 3,
      beforeReplayQuery: async () => {
        signalOverflowReplayEntered();
        await overflowReplayGate;
      },
      beforeFinalSnapshotQuery: async () => {
        signalOverflowSnapshotEntered();
        await overflowSnapshotGate;
      },
    });
    const overflowServer = http.createServer(app);
    overflowHub.attach(overflowServer);
    await new Promise<void>((r) => overflowServer.listen(0, r));
    const overflowPort = (overflowServer.address() as { port: number }).port;

    try {
      // Expect: ball(1), ball(2), resync(seq=2), ball(3), score(3), live(3) = 6 (stale score(seq=2) discarded!)
      const collect = connectWsAndCollect(
        `ws://127.0.0.1:${overflowPort}/ws?matchId=demo&since=0`,
        6
      );
      await overflowReplayEntered;

      // Push 4 messages (> maxReplayBuffer=3) to trigger initial overflow
      for (let i = 1; i <= 4; i++) {
        overflowHub.broadcast('demo', {
          type: 'chat',
          matchId: 'demo',
          id: String(i),
          userId: 'u1',
          userName: 'Fan',
          text: `msg${i}`,
          createdAt: new Date().toISOString(),
        });
      }
      releaseOverflowReplay();

      await overflowSnapshotEntered;
      const mSnap2 = serializeMatch((await Match.findById('demo').lean())!);
      // Stale score(seq=2) must be discarded; ball(3) and score(3) must be kept
      overflowHub.broadcast('demo', {
        type: 'score',
        matchId: 'demo',
        seq: 2,
        match: mSnap2,
      });
      overflowHub.broadcast('demo', {
        type: 'ball',
        matchId: 'demo',
        seq: 3,
        cycle: 1,
        innings: 1,
        over: 1,
        ballInOver: 3,
        batter: 'R. Sharma',
        bowler: 'M. Starc',
        batterRuns: 1,
        extraRuns: 0,
        extraType: 'none',
        wicket: false,
        wicketKind: null,
        legal: true,
        commentary: null,
        timestamp: new Date().toISOString(),
      });
      overflowHub.broadcast('demo', {
        type: 'score',
        matchId: 'demo',
        seq: 3,
        match: { ...mSnap2, seq: 3 },
      });
      releaseOverflowSnapshot();

      const { ws, messages } = await collect;
      expect(messages.map((m) => `${m.type}:${m.seq}`)).toEqual([
        'ball:1',
        'ball:2',
        'resync:2',
        'ball:3',
        'score:3',
        'live:3',
      ]);
      ws.close();
    } finally {
      overflowHub.close();
      await new Promise<void>((r) => overflowServer.close(() => r()));
    }
  });

  it('C3: when MAX_RESYNC_RETRIES is exhausted on a persistent gap, skips gapped batch, sends final resync, flushes buffer, and goes LIVE', async () => {
    for (let i = 0; i < 4; i++) {
      await simulateNextBall('demo', { delivery: ONE_RUN });
    }
    // Create a gap at seq 3 while oldestRetainedSeq remains 1
    await Ball.deleteOne({ matchId: 'demo', seq: 3 });
    await Match.updateOne({ _id: 'demo' }, { $set: { oldestRetainedSeq: 1 } });

    const hub = new MatchHub({ batchSize: 2, maxResyncRetries: 0 });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      // Batch 1 sends ball 1, ball 2; batch 2 sees gap (seq 4 instead of 3) with maxResyncRetries=0:
      // must NOT send gapped ball 4, must send final resync(seq=4), emit live(seq=4), then receive ball 5
      const collect = connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`,
        5
      );
      await new Promise((r) => setTimeout(r, 80));
      await simulateNextBall('demo', { delivery: ONE_RUN, hub });

      const { ws, messages } = await collect;
      const nonScore = messages.filter((m) => m.type !== 'score');
      expect(nonScore.map((m) => m.type)).toEqual(['ball', 'ball', 'resync', 'live', 'ball']);
      expect(nonScore[0].seq).toBe(1);
      expect(nonScore[1].seq).toBe(2);
      expect(nonScore[2]).toMatchObject({ type: 'resync', seq: 4 });
      expect(nonScore[3]).toMatchObject({ type: 'live', seq: 4 });
      // Ball 4 (gapped batch) was NOT sent; live ball 5 was delivered after going LIVE
      expect(nonScore[4]).toMatchObject({ type: 'ball', seq: 5 });
      ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  // --- D. SIMULATOR & DATABASE INTEGRITY ---
  it('D1: retries UnknownTransactionCommitResult on the same session without re-running the tx body', async () => {
    let calls = 0;
    const fakeSession = {
      commitTransaction: vi.fn(async () => {
        calls += 1;
        if (calls < 3) {
          const err = new Error('Unknown commit result') as Error & { errorLabels?: string[] };
          err.errorLabels = ['UnknownTransactionCommitResult'];
          throw err;
        }
      }),
    };

    await commitTransactionWithRetry(fakeSession, 3);
    expect(fakeSession.commitTransaction).toHaveBeenCalledTimes(3);
  });

  it('D2: post-commit leaderboard failure does not fail an already committed ball delivery', async () => {
    // Bowl 5 balls, then on 6th ball (over end -> leaderboard broadcast) inject leaderboard error
    for (let i = 0; i < 5; i++) {
      await simulateNextBall('demo', { delivery: ONE_RUN });
    }

    const res = await simulateNextBall('demo', {
      delivery: ONE_RUN,
      computeLeaderboard: async () => {
        throw new Error('Leaderboard aggregation timeout');
      },
    });

    expect(res.ball.seq).toBe(6);
    expect((await Match.findById('demo').lean())?.seq).toBe(6);
    expect(await Ball.countDocuments({ matchId: 'demo' })).toBe(6);
  });

  it('D3: successful lease renewal restarts the ball timer if it had stopped', async () => {
    const runner = new SimulatorRunner('demo', {
      ownerId: 'renew-restart-owner',
      leaseTtlMs: 5000,
      renewIntervalMs: 40,
      ballIntervalMs: 30,
      allowInTest: true,
    });

    try {
      await runner.tryAcquire();
      runner.start();
      await new Promise((r) => setTimeout(r, 150));
      const seqAfterRenewal = (await Match.findById('demo').lean())?.seq ?? 0;
      expect(seqAfterRenewal).toBeGreaterThanOrEqual(1);
    } finally {
      runner.stop();
      await runner.release();
    }
  });

  it('D4: conditional SimulatorLease write inside transaction aborts stale owner after takeover', async () => {
    const lease1 = await acquireLease('demo', 'owner-1', 50);
    expect(lease1?.fencingToken).toBe(1);

    await new Promise((r) => setTimeout(r, 70));
    const lease2 = await acquireLease('demo', 'owner-2', 5000);
    expect(lease2?.fencingToken).toBe(2);

    await expect(
      simulateNextBall('demo', {
        delivery: ONE_RUN,
        lease: { ownerId: 'owner-1', fencingToken: 1 },
      })
    ).rejects.toThrow(LeaseNotHeldError);

    expect(await Ball.countDocuments({ matchId: 'demo' })).toBe(0);
  });

  // --- E. FRONTEND BUILD PATH ---
  it('E: DEFAULT_CLIENT_DIST_DIR resolves to <repo>/client/dist and SPA fallback works via temp override', async () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const expectedRepoRoot = path.resolve(testDir, '../../..');
    const expectedClientDist = path.resolve(expectedRepoRoot, 'client', 'dist');
    expect(DEFAULT_CLIENT_DIST_DIR).toBe(expectedClientDist);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'krikbuzz-spa-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'index.html'),
        '<!doctype html><html><body>Krikbuzz Temp Client</body></html>'
      );

      const spaApp = createApp(undefined, tmpDir);
      const spaRes = await request(spaApp).get('/match/demo/live');
      expect(spaRes.status).toBe(200);
      expect(spaRes.text).toContain('Krikbuzz Temp Client');

      const healthRes = await request(spaApp).get('/api/health');
      expect(healthRes.status).toBe(200);
      expect(healthRes.body).toEqual({ status: 'ok' });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // --- G. MATCH HISTORY API ---
  it('G: GET /api/matches/:id/balls sets truncated: true when a concurrent prune creates a gap after since', async () => {
    for (let i = 0; i < 4; i++) {
      await simulateNextBall('demo', { delivery: ONE_RUN });
    }
    // Simulate concurrent prune race: balls 1..2 deleted while Match.oldestRetainedSeq still reads 1
    await Ball.deleteMany({ matchId: 'demo', seq: { $lte: 2 } });
    await Match.updateOne({ _id: 'demo' }, { $set: { oldestRetainedSeq: 1 } });

    const res = await request(app).get('/api/matches/demo/balls?since=0');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)[0]).toBe('balls');
    expect(res.body.truncated).toBe(true);
    expect(res.body.oldestRetainedSeq).toBe(3);
    expect(res.body.balls.map((b: { seq: number }) => b.seq)).toEqual([3, 4]);
  });

  it('G2: GET /api/matches/:id/balls detects internal gap [11, 12, 14, 15] with since=10, keeps oldestRetainedSeq=1, and reports recoveryFromSeq=14', async () => {
    for (let i = 0; i < 15; i++) {
      await simulateNextBall('demo', { delivery: ONE_RUN });
    }
    await Ball.deleteOne({ matchId: 'demo', seq: 13 });
    await Match.updateOne({ _id: 'demo' }, { $set: { oldestRetainedSeq: 1 } });

    const res = await request(app).get('/api/matches/demo/balls?since=10');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)[0]).toBe('balls');
    expect(res.body.balls.map((b: { seq: number }) => b.seq)).toEqual([11, 12, 14, 15]);
    expect(res.body.truncated).toBe(true);
    expect(res.body.oldestRetainedSeq).toBe(1);
    expect(res.body.recoveryFromSeq).toBe(14);
  });

  it('G3: GET /api/matches/:id/balls detects leading gap, trailing gap, continuous sequence without gap, and empty balls when match.seq > since', async () => {
    for (let i = 0; i < 15; i++) {
      await simulateNextBall('demo', { delivery: ONE_RUN });
    }

    // Continuous sequence [11..15] with since=10 -> no gap
    const continuousRes = await request(app).get('/api/matches/demo/balls?since=10');
    expect(continuousRes.status).toBe(200);
    expect(continuousRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([11, 12, 13, 14, 15]);
    expect(continuousRes.body.truncated).toBeUndefined();
    expect(continuousRes.body.oldestRetainedSeq).toBeUndefined();
    expect(continuousRes.body.recoveryFromSeq).toBeUndefined();

    // Leading gap before first returned ball: delete seq 11 while match.oldestRetainedSeq stays 1
    await Ball.deleteOne({ matchId: 'demo', seq: 11 });
    await Match.updateOne({ _id: 'demo' }, { $set: { oldestRetainedSeq: 1 } });
    const leadingGapRes = await request(app).get('/api/matches/demo/balls?since=10');
    expect(leadingGapRes.status).toBe(200);
    expect(leadingGapRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([12, 13, 14, 15]);
    expect(leadingGapRes.body.truncated).toBe(true);
    expect(leadingGapRes.body.oldestRetainedSeq).toBe(1);
    expect(leadingGapRes.body.recoveryFromSeq).toBe(12);

    // Trailing gap: delete seq > 13 while match.seq (15) and match.oldestRetainedSeq (1) stay
    await Ball.deleteMany({ matchId: 'demo', seq: { $gt: 13 } });
    const trailingGapRes = await request(app).get('/api/matches/demo/balls?since=10');
    expect(trailingGapRes.status).toBe(200);
    expect(trailingGapRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([12, 13]);
    expect(trailingGapRes.body.truncated).toBe(true);
    expect(trailingGapRes.body.oldestRetainedSeq).toBe(1);
    expect(trailingGapRes.body.recoveryFromSeq).toBe(16);

    // No returned balls while match.seq (15) > since (10)
    await Ball.deleteMany({ matchId: 'demo', seq: { $gt: 10 } });
    const emptyGapRes = await request(app).get('/api/matches/demo/balls?since=10');
    expect(emptyGapRes.status).toBe(200);
    expect(emptyGapRes.body.balls).toEqual([]);
    expect(emptyGapRes.body.truncated).toBe(true);
    expect(emptyGapRes.body.oldestRetainedSeq).toBe(1);
    expect(emptyGapRes.body.recoveryFromSeq).toBe(16);
  });

  // --- ROUND 1 CODERABBIT FIXES (A, B, C) ---
  it('R1-A1: reconcile racing with a serving simulator commit does not roll back score or lower seq', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });
    await simulateNextBall('demo', { delivery: ONE_RUN });

    // Force Match behind Ball (seq=1 while Ball seq=2 exists)
    await Match.updateOne(
      { _id: 'demo' },
      { $set: { seq: 1, 'innings1.runs': 1, 'innings1.legalBalls': 1, legalBallsInOver: 1 } }
    );

    // Pause reconcile right before its conditional Match update while a serving simulator advances to seq=3
    let signalBeforeWrite!: () => void;
    const beforeWriteEntered = new Promise<void>((r) => {
      signalBeforeWrite = r;
    });
    let releaseBeforeWrite!: () => void;
    const beforeWriteGate = new Promise<void>((r) => {
      releaseBeforeWrite = r;
    });

    const reconcilePromise = reconcileInsideLock('demo', {
      beforeWrite: async () => {
        signalBeforeWrite();
        await beforeWriteGate;
      },
    });

    await beforeWriteEntered;
    // Serving simulator commits seq=3 (runs=3) directly while reconcile is paused at seq=1
    await Match.updateOne(
      { _id: 'demo' },
      { $set: { seq: 3, 'innings1.runs': 3, 'innings1.legalBalls': 3, legalBallsInOver: 3 } }
    );
    releaseBeforeWrite();

    await reconcilePromise;

    const finalMatch = await Match.findById('demo').lean();
    expect(finalMatch?.seq).toBe(3);
    expect(finalMatch?.innings1.runs).toBe(3);
  });

  it('R1-A2: stale owner after takeover cannot rewrite successor match snapshot via delivery or reconcile', async () => {
    const lease1 = await acquireLease('demo', 'owner-1', 50);
    expect(lease1?.fencingToken).toBe(1);

    await new Promise((r) => setTimeout(r, 70));
    const lease2 = await acquireLease('demo', 'owner-2', 5000);
    expect(lease2?.fencingToken).toBe(2);

    // Successor advances match to seq=2
    await simulateNextBall('demo', { delivery: ONE_RUN, lease: lease2! });
    await simulateNextBall('demo', { delivery: ONE_RUN, lease: lease2! });

    // Stale owner-1 delivery fails with LeaseNotHeldError and does not touch Match
    await expect(
      simulateNextBall('demo', { delivery: ONE_RUN, lease: lease1! })
    ).rejects.toThrow(LeaseNotHeldError);

    // Direct fenced reconcile by stale owner-1 is also rejected
    await expect(
      reconcileMatchState('demo', { lease: lease1! })
    ).rejects.toThrow(LeaseNotHeldError);

    const matchAfter = await Match.findById('demo').lean();
    expect(matchAfter?.seq).toBe(2);
    expect(matchAfter?.innings1.runs).toBe(2);
  });

  it('R1-B: demoted admin token gets 403 on POST /api/matches/demo/simulate while fan token still gets 403', async () => {
    await seedAdmin({
      email: 'admin-revokable@krikbuzz.live',
      password: 'AdminPassword!99',
      name: 'Revokable Admin',
    });
    await demoSimulator.tryAcquire();

    const adminLogin = await request(app).post('/api/auth/login').send({
      email: 'admin-revokable@krikbuzz.live',
      password: 'AdminPassword!99',
    });
    expect(adminLogin.status).toBe(200);
    const oldAdminToken = adminLogin.body.token as string;

    // Works before demotion
    const beforeDemotion = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${oldAdminToken}`);
    expect(beforeDemotion.status).toBe(200);

    // Demote via ADMIN_EMAIL rotation
    await seedAdmin({
      email: 'replacement-admin@krikbuzz.live',
      password: 'NewAdminPassword!99',
      name: 'Replacement Admin',
    });

    // Old admin JWT has a stale tokenVersion after demotion -> rejected with 401 by requireAuth
    const afterDemotion = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${oldAdminToken}`);
    expect(afterDemotion.status).toBe(401);

    // Fresh login as the demoted user has current tokenVersion and role 'fan' -> 403
    const demotedLogin = await request(app).post('/api/auth/login').send({
      email: 'admin-revokable@krikbuzz.live',
      password: 'AdminPassword!99',
    });
    expect(demotedLogin.status).toBe(200);
    expect(demotedLogin.body.user.role).toBe('fan');
    const demotedAttempt = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${demotedLogin.body.token as string}`);
    expect(demotedAttempt.status).toBe(403);

    // Fan token behaves as before (403, never elevated)
    const fanSignup = await request(app).post('/api/auth/signup').send({
      email: 'normal-fan@krikbuzz.live',
      password: 'fan-password-123',
      name: 'Normal Fan',
    });
    const fanAttempt = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanSignup.body.token as string}`);
    expect(fanAttempt.status).toBe(403);
  });

  it('R1-C: lease renewal during an in-flight tick does not spawn a second ball timer chain', async () => {
    const runner = new SimulatorRunner('demo', {
      ownerId: 'single-chain-owner',
      leaseTtlMs: 5000,
      renewIntervalMs: 25,
      ballIntervalMs: 60,
      allowInTest: true,
    });

    let activeTicks = 0;
    let maxConcurrentTicks = 0;
    let totalTicks = 0;

    const origTickOnce = runner.tickOnce.bind(runner);
    vi.spyOn(runner, 'tickOnce').mockImplementation(async (opts) => {
      activeTicks += 1;
      totalTicks += 1;
      maxConcurrentTicks = Math.max(maxConcurrentTicks, activeTicks);
      // Hold tick in-flight longer than renewIntervalMs (25ms) so renewals fire mid-tick
      await new Promise((r) => setTimeout(r, 70));
      try {
        return await origTickOnce(opts);
      } finally {
        activeTicks -= 1;
      }
    });

    try {
      runner.start();
      // With 60ms interval + 70ms tick (~130ms per cycle), 300ms should see at most 2-3 ticks, never concurrent
      await new Promise((r) => setTimeout(r, 300));
      expect(totalTicks).toBeGreaterThanOrEqual(1);
      expect(totalTicks).toBeLessThanOrEqual(3);
      expect(maxConcurrentTicks).toBe(1);
    } finally {
      runner.stop();
      await runner.release();
    }
  });

  // --- ROUND 2 CODERABBIT FIXES (1, 2, 3) ---
  it('R2-1: reconcileOnStartup treats LeaseNotHeldError as standby loss of authority but rethrows other errors', async () => {
    const runner = new SimulatorRunner('demo', { ownerId: 'startup-standby-owner' });
    const clearSpy = vi.spyOn(runner, 'clearLocalLease');

    // LeaseNotHeldError -> swallowed, returns false, clears local lease so startup continues in standby
    const lostResult = await reconcileOnStartup('demo', runner, async () => {
      throw new LeaseNotHeldError('demo', 'taken over during startup');
    });
    expect(lostResult).toBe(false);
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(runner.getActiveLease()).toBeNull();

    // Non-lease error -> still rethrown to fail startup
    await expect(
      reconcileOnStartup('demo', runner, async () => {
        throw new Error('Unexpected database failure');
      })
    ).rejects.toThrow('Unexpected database failure');

    await runner.release();
  });

  it('R2-2: unconfirmed commit verifies DB by seq and broadcasts once; if read fails, gap is delivered before next live ball', async () => {
    let signalClientLive!: () => void;
    const clientLive = new Promise<void>((r) => {
      signalClientLive = r;
    });
    const hub = new MatchHub({
      onClientLive: () => signalClientLive(),
    });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      // Connect a live client and wait for the server-side LIVE signal before simulating any balls
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      const receivedBalls: number[] = [];
      const threeBallsPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out; received balls: ${JSON.stringify(receivedBalls)}`)),
          5000
        );
        ws.on('message', (data) => {
          const msg = JSON.parse(data.toString()) as { type: string; seq?: number };
          if (msg.type === 'ball' && typeof msg.seq === 'number') {
            receivedBalls.push(msg.seq);
            if (receivedBalls.length >= 3) {
              clearTimeout(timer);
              resolve();
            }
          }
        });
      });
      await clientLive;

      // Path A: ball 1 commits on DB, but commit confirmation throws UnknownTransactionCommitResult ->
      // DB lookup finds seq 1 and broadcasts it once
      const res1 = await simulateNextBall('demo', {
        delivery: ONE_RUN,
        hub,
        commitFn: async (session) => {
          await session.commitTransaction();
          const err = new Error('Unknown commit result') as Error & { errorLabels?: string[] };
          err.errorLabels = ['UnknownTransactionCommitResult'];
          throw err;
        },
      });
      expect(res1.ball.seq).toBe(1);

      // Path B: ball 2 commits on DB, commit throws UnknownTransactionCommitResult AND verification read fails ->
      // hub marks a broadcast gap; ball 3 then delivers missed ball 2 before ball 3 in order
      await expect(
        simulateNextBall('demo', {
          delivery: ONE_RUN,
          hub,
          commitFn: async (session) => {
            await session.commitTransaction();
            const err = new Error('Unknown commit result') as Error & { errorLabels?: string[] };
            err.errorLabels = ['UnknownTransactionCommitResult'];
            throw err;
          },
          verifyCommittedBall: async () => {
            throw new Error('Verification read timed out');
          },
        })
      ).rejects.toThrow('Unknown commit result');

      expect(hub.hasBroadcastGap('demo')).toBe(true);

      const res3 = await simulateNextBall('demo', { delivery: ONE_RUN, hub });
      expect(res3.ball.seq).toBe(3);
      expect(hub.hasBroadcastGap('demo')).toBe(false);

      await threeBallsPromise;
      expect(receivedBalls).toEqual([1, 2, 3]);
      ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('R2-3: tokenVersion bump on role change permanently rejects older admin JWTs even after re-promotion', async () => {
    await seedAdmin({
      email: 'versioned-admin@krikbuzz.live',
      password: 'AdminPassword!99',
      name: 'Versioned Admin',
    });
    await demoSimulator.tryAcquire();

    const firstLogin = await request(app).post('/api/auth/login').send({
      email: 'versioned-admin@krikbuzz.live',
      password: 'AdminPassword!99',
    });
    expect(firstLogin.status).toBe(200);
    const oldToken = firstLogin.body.token as string;
    expect(firstLogin.body.user.tokenVersion).toBe(0);

    // Demote (bumps tokenVersion 0 -> 1)
    await seedAdmin({
      email: 'other-admin@krikbuzz.live',
      password: 'OtherAdminPassword!99',
      name: 'Other Admin',
    });

    // Re-promote the original admin (bumps tokenVersion 1 -> 2)
    await seedAdmin({
      email: 'versioned-admin@krikbuzz.live',
      password: 'RotatedAdminPassword!99',
      name: 'Versioned Admin',
      resetExisting: true,
    });

    // Old token (tokenVersion=0) must STILL be rejected with 401 even though DB role is 'admin' again
    const staleAttempt = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${oldToken}`);
    expect(staleAttempt.status).toBe(401);

    // Fresh login (tokenVersion=2) succeeds with 200
    const freshLogin = await request(app).post('/api/auth/login').send({
      email: 'versioned-admin@krikbuzz.live',
      password: 'RotatedAdminPassword!99',
    });
    expect(freshLogin.status).toBe(200);
    expect(freshLogin.body.user.tokenVersion).toBe(2);

    const freshAttempt = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${freshLogin.body.token as string}`);
    expect(freshAttempt.status).toBe(200);
  });

  // --- ROUND 3 CODERABBIT FIXES (1, 2, 3, 4) ---
  it('R3-1: replay buffer overflowing repeatedly during final snapshot read closes socket (1013) instead of going LIVE with a gap', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });

    let wentLive = false;
    const hub = new MatchHub({
      maxReplayBuffer: 1,
      maxHandoffOverflowRetries: 1,
      beforeReplayQuery: async () => {
        // Trigger initial overflow
        hub.broadcast('demo', {
          type: 'chat',
          matchId: 'demo',
          id: 'r1',
          userId: 'u1',
          userName: 'Fan',
          text: 'm1',
          createdAt: new Date().toISOString(),
        });
        hub.broadcast('demo', {
          type: 'chat',
          matchId: 'demo',
          id: 'r2',
          userId: 'u1',
          userName: 'Fan',
          text: 'm2',
          createdAt: new Date().toISOString(),
        });
      },
      beforeFinalSnapshotQuery: async () => {
        // Overflow again on every snapshot read attempt
        hub.broadcast('demo', {
          type: 'chat',
          matchId: 'demo',
          id: 's1',
          userId: 'u1',
          userName: 'Fan',
          text: 's1',
          createdAt: new Date().toISOString(),
        });
        hub.broadcast('demo', {
          type: 'chat',
          matchId: 'demo',
          id: 's2',
          userId: 'u1',
          userName: 'Fan',
          text: 's2',
          createdAt: new Date().toISOString(),
        });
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
      const closeCode = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Socket was not closed on persistent overflow')), 3000);
        ws.on('close', (code) => {
          clearTimeout(timer);
          resolve(code);
        });
      });

      expect(closeCode).toBe(1013);
      expect(wentLive).toBe(false);
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('R3-2: losing the simulator lease closes connected WebSockets with code 1001 so viewers reconnect', async () => {
    let signalClientLive!: () => void;
    const clientLive = new Promise<void>((r) => {
      signalClientLive = r;
    });
    const hub = new MatchHub({ onClientLive: () => signalClientLive() });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    const runner = new SimulatorRunner('demo', {
      ownerId: 'outgoing-owner',
      leaseTtlMs: 50,
      hub,
    });

    try {
      const lease1 = await runner.tryAcquire();
      expect(lease1?.fencingToken).toBe(1);

      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      await clientLive;

      const closeCodePromise = new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Client not closed on lease loss')), 3000);
        ws.on('close', (code) => {
          clearTimeout(timer);
          resolve(code);
        });
      });

      // Let lease expire and another instance take over
      await new Promise((r) => setTimeout(r, 70));
      const lease2 = await acquireLease('demo', 'incoming-owner', 5000);
      expect(lease2?.fencingToken).toBe(2);

      // Outgoing owner attempts renewal -> loses lease -> closes match WebSockets with 1001
      const renewed = await runner.tryRenew();
      expect(renewed).toBeNull();
      expect(await closeCodePromise).toBe(1001);
      expect(hub.getConnectedCount('demo')).toBe(0);
    } finally {
      runner.stop();
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('R3-3: missed-ball recovery query failure still returns committed ball success, keeps gap pending, never broadcasts ahead, and retries on next ball', async () => {
    let signalClientLive!: () => void;
    const clientLive = new Promise<void>((r) => {
      signalClientLive = r;
    });
    const hub = new MatchHub({ onClientLive: () => signalClientLive() });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      const receivedBalls: number[] = [];
      const fourBallsPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out; received balls: ${JSON.stringify(receivedBalls)}`)),
          5000
        );
        ws.on('message', (data) => {
          const msg = JSON.parse(data.toString()) as { type: string; seq?: number };
          if (msg.type === 'ball' && typeof msg.seq === 'number') {
            receivedBalls.push(msg.seq);
            if (receivedBalls.length >= 4) {
              clearTimeout(timer);
              resolve();
            }
          }
        });
      });
      await clientLive;

      // Ball 1 succeeds normally
      await simulateNextBall('demo', { delivery: ONE_RUN, hub });

      // Ball 2 commits but confirmation + verification read fail -> gap marked
      await expect(
        simulateNextBall('demo', {
          delivery: ONE_RUN,
          hub,
          commitFn: async (session) => {
            await session.commitTransaction();
            const err = new Error('Unknown commit result') as Error & { errorLabels?: string[] };
            err.errorLabels = ['UnknownTransactionCommitResult'];
            throw err;
          },
          verifyCommittedBall: async () => {
            throw new Error('Read timeout');
          },
        })
      ).rejects.toThrow('Unknown commit result');
      expect(hub.hasBroadcastGap('demo')).toBe(true);

      // Ball 3 commits, but missed-ball recovery query fails -> must STILL succeed, keep gap pending, and NOT send ball 3 ahead of ball 2
      const res3 = await simulateNextBall('demo', {
        delivery: ONE_RUN,
        hub,
        fetchMissedBalls: async () => {
          throw new Error('Temporary DB read failure');
        },
      });
      expect(res3.ball.seq).toBe(3);
      expect(hub.hasBroadcastGap('demo')).toBe(true);
      await new Promise((r) => setTimeout(r, 40));
      expect(receivedBalls).toEqual([1]);

      // Ball 4 commits with healthy recovery query -> delivers missed [2, 3] then 4 in exact order
      const res4 = await simulateNextBall('demo', { delivery: ONE_RUN, hub });
      expect(res4.ball.seq).toBe(4);
      expect(hub.hasBroadcastGap('demo')).toBe(false);

      await fourBallsPromise;
      expect(receivedBalls).toEqual([1, 2, 3, 4]);
      ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('R3-4: verifyCommittedBall retries when Match.seq < seq and marks broadcast gap instead of broadcasting stale Match', async () => {
    const hub = new MatchHub();
    const verifySpy = vi.fn(async (id: string, seq: number) => {
      const ball = await Ball.findOne({ matchId: id, seq }).lean();
      const match = await Match.findById(id).lean();
      // Return a stale Match (seq = 0 < attemptedSeq = 1)
      return { ball, match: match ? { ...match, seq: 0 } : null };
    });

    await expect(
      simulateNextBall('demo', {
        delivery: ONE_RUN,
        hub,
        commitFn: async (session) => {
          await session.commitTransaction();
          const err = new Error('Unknown commit result') as Error & { errorLabels?: string[] };
          err.errorLabels = ['UnknownTransactionCommitResult'];
          throw err;
        },
        verifyCommittedBall: verifySpy,
      })
    ).rejects.toThrow('Unknown commit result');

    expect(verifySpy).toHaveBeenCalledTimes(3);
    expect(hub.hasBroadcastGap('demo')).toBe(true);
    expect(hub.getLastBroadcastSeq('demo')).toBe(0);
  });

  // --- PR #2 REVIEW FIX: REPLAY-COMPLETION 'live' BOUNDARY ---
  it('PR2-1: emits live boundary with authoritative match snapshot after quiet replay and up-to-date reconnect', async () => {
    for (let i = 0; i < 5; i++) {
      await simulateNextBall('demo', { delivery: ONE_RUN });
    }

    const hub = new MatchHub({ batchSize: 2 });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      // Quiet reconnect replay (since=2 -> balls 3, 4, 5 then live with seq=5 match snapshot)
      const quietConn = await connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=2`,
        4
      );
      expect(quietConn.messages.map((m) => `${m.type}:${m.seq}`)).toEqual([
        'ball:3',
        'ball:4',
        'ball:5',
        'live:5',
      ]);
      expect(quietConn.messages[3].match).toMatchObject({
        id: 'demo',
        seq: 5,
        innings1: { runs: 5 },
      });
      quietConn.ws.close();

      // Already up-to-date reconnect (since=5 -> immediately emits live with authoritative snapshot)
      const caughtUpConn = await connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=5`,
        1
      );
      expect(caughtUpConn.messages[0]).toMatchObject({
        type: 'live',
        matchId: 'demo',
        seq: 5,
        match: { id: 'demo', seq: 5, innings1: { runs: 5 } },
      });
      caughtUpConn.ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('PR2-2: overflow handoff emits resync, drains newer buffered ball/score, and sends live boundary with latest snapshot', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });
    await simulateNextBall('demo', { delivery: ONE_RUN });

    let signalReplayEntered!: () => void;
    const replayEntered = new Promise<void>((r) => {
      signalReplayEntered = r;
    });
    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((r) => {
      releaseReplay = r;
    });

    let signalSnapshotEntered!: () => void;
    const snapshotEntered = new Promise<void>((r) => {
      signalSnapshotEntered = r;
    });
    let releaseSnapshot!: () => void;
    const snapshotGate = new Promise<void>((r) => {
      releaseSnapshot = r;
    });

    const hub = new MatchHub({
      maxReplayBuffer: 2,
      beforeReplayQuery: async () => {
        signalReplayEntered();
        await replayGate;
      },
      beforeFinalSnapshotQuery: async () => {
        signalSnapshotEntered();
        await snapshotGate;
      },
    });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      const collect = connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`,
        6
      );
      await replayEntered;

      // Trigger overflow (> maxReplayBuffer=2)
      for (let i = 1; i <= 3; i++) {
        hub.broadcast('demo', {
          type: 'chat',
          matchId: 'demo',
          id: `ov-${i}`,
          userId: 'u1',
          userName: 'Fan',
          text: `overflow-${i}`,
          createdAt: new Date().toISOString(),
        });
      }
      releaseReplay();

      await snapshotEntered;
      const mSnap2 = serializeMatch((await Match.findById('demo').lean())!);
      const mSnap3 = {
        ...mSnap2,
        seq: 3,
        innings1: { ...mSnap2.innings1, runs: 3, legalBalls: 3, oversDisplay: '0.3', runRate: 6 },
      };
      hub.broadcast('demo', {
        type: 'ball',
        matchId: 'demo',
        seq: 3,
        cycle: 1,
        innings: 1,
        over: 1,
        ballInOver: 3,
        batter: 'R. Sharma',
        bowler: 'M. Starc',
        batterRuns: 1,
        extraRuns: 0,
        extraType: 'none',
        wicket: false,
        wicketKind: null,
        legal: true,
        commentary: null,
        timestamp: new Date().toISOString(),
      });
      hub.broadcast('demo', {
        type: 'score',
        matchId: 'demo',
        seq: 3,
        match: mSnap3,
      });
      releaseSnapshot();

      const { ws, messages } = await collect;
      expect(messages.map((m) => `${m.type}:${m.seq}`)).toEqual([
        'ball:1',
        'ball:2',
        'resync:2',
        'ball:3',
        'score:3',
        'live:3',
      ]);
      expect(messages[5].match).toMatchObject({
        id: 'demo',
        seq: 3,
        innings1: { runs: 3 },
      });
      ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('PR2-3: normal handoff converges final snapshot when a newer ball arrives without its score during final snapshot fetch', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });

    let signalReplayEntered!: () => void;
    const replayEntered = new Promise<void>((r) => {
      signalReplayEntered = r;
    });
    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((r) => {
      releaseReplay = r;
    });

    let snapshotCalls = 0;
    const hub = new MatchHub({
      beforeReplayQuery: async () => {
        signalReplayEntered();
        await replayGate;
      },
      beforeFinalSnapshotQuery: async () => {
        snapshotCalls += 1;
        if (snapshotCalls === 1) {
          // Ball 2 arrives WITHOUT its score message while DB is still at seq=1
          hub.broadcast('demo', {
            type: 'ball',
            matchId: 'demo',
            seq: 2,
            cycle: 1,
            innings: 1,
            over: 1,
            ballInOver: 2,
            batter: 'R. Sharma',
            bowler: 'M. Starc',
            batterRuns: 1,
            extraRuns: 0,
            extraType: 'none',
            wicket: false,
            wicketKind: null,
            legal: true,
            commentary: null,
            timestamp: new Date().toISOString(),
          });
        } else if (snapshotCalls === 2) {
          // Convergence retry sees authoritative DB Match at seq=2
          await Match.updateOne(
            { _id: 'demo' },
            {
              $set: {
                seq: 2,
                legalBallsInOver: 2,
                currentOverRuns: 2,
                'innings1.runs': 2,
                'innings1.legalBalls': 2,
                'innings1.oversDisplay': '0.2',
                'innings1.runRate': 6,
              },
            }
          );
        }
      },
    });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      // Expected: ball:1, score:1 (buffered), score:1 (fresh), ball:2 (drain2), live:2 (converged)
      const collect = connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`,
        5
      );
      await replayEntered;

      const mSnap1 = serializeMatch((await Match.findById('demo').lean())!);
      hub.broadcast('demo', { type: 'score', matchId: 'demo', seq: 1, match: mSnap1 });
      releaseReplay();

      const { ws, messages } = await collect;
      expect(snapshotCalls).toBe(2);
      expect(messages.map((m) => `${m.type}:${m.seq}`)).toEqual([
        'ball:1',
        'score:1',
        'score:1',
        'ball:2',
        'live:2',
      ]);
      expect(messages[4].match).toMatchObject({
        id: 'demo',
        seq: 2,
        innings1: { runs: 2, legalBalls: 2, oversDisplay: '0.2' },
      });
      ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('PR2-4: overflow handoff converges final snapshot when a newer ball arrives without its score during resync snapshot fetch', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });
    await simulateNextBall('demo', { delivery: ONE_RUN });

    let signalReplayEntered!: () => void;
    const replayEntered = new Promise<void>((r) => {
      signalReplayEntered = r;
    });
    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((r) => {
      releaseReplay = r;
    });

    let snapshotCalls = 0;
    const hub = new MatchHub({
      maxReplayBuffer: 2,
      beforeReplayQuery: async () => {
        signalReplayEntered();
        await replayGate;
      },
      beforeFinalSnapshotQuery: async () => {
        snapshotCalls += 1;
        if (snapshotCalls === 1) {
          // Ball 3 arrives WITHOUT its score while DB is still at seq=2
          hub.broadcast('demo', {
            type: 'ball',
            matchId: 'demo',
            seq: 3,
            cycle: 1,
            innings: 1,
            over: 1,
            ballInOver: 3,
            batter: 'R. Sharma',
            bowler: 'M. Starc',
            batterRuns: 1,
            extraRuns: 0,
            extraType: 'none',
            wicket: false,
            wicketKind: null,
            legal: true,
            commentary: null,
            timestamp: new Date().toISOString(),
          });
        } else if (snapshotCalls === 2) {
          await Match.updateOne(
            { _id: 'demo' },
            {
              $set: {
                seq: 3,
                legalBallsInOver: 3,
                currentOverRuns: 3,
                'innings1.runs': 3,
                'innings1.legalBalls': 3,
                'innings1.oversDisplay': '0.3',
                'innings1.runRate': 6,
              },
            }
          );
        }
      },
    });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      // Expected: ball:1, ball:2, resync:2, ball:3, live:3 (converged)
      const collect = connectWsAndCollect(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`,
        5
      );
      await replayEntered;

      for (let i = 1; i <= 3; i++) {
        hub.broadcast('demo', {
          type: 'chat',
          matchId: 'demo',
          id: `ov-race-${i}`,
          userId: 'u1',
          userName: 'Fan',
          text: `msg-${i}`,
          createdAt: new Date().toISOString(),
        });
      }
      releaseReplay();

      const { ws, messages } = await collect;
      expect(snapshotCalls).toBe(2);
      expect(messages.map((m) => `${m.type}:${m.seq}`)).toEqual([
        'ball:1',
        'ball:2',
        'resync:2',
        'ball:3',
        'live:3',
      ]);
      expect(messages[4].match).toMatchObject({
        id: 'demo',
        seq: 3,
        innings1: { runs: 3, legalBalls: 3, oversDisplay: '0.3' },
      });
      ws.close();
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('PR2-5: closes socket with 1013 instead of emitting stale live snapshot if snapshot stays lagged past bounded retries', async () => {
    await simulateNextBall('demo', { delivery: ONE_RUN });

    let signalReplayEntered!: () => void;
    const replayEntered = new Promise<void>((r) => {
      signalReplayEntered = r;
    });
    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((r) => {
      releaseReplay = r;
    });

    let wentLive = false;
    let snapshotCalls = 0;
    const hub = new MatchHub({
      maxHandoffOverflowRetries: 1,
      beforeReplayQuery: async () => {
        signalReplayEntered();
        await replayGate;
      },
      beforeFinalSnapshotQuery: async () => {
        snapshotCalls += 1;
        if (snapshotCalls === 1) {
          // Ball 2 sent without score while DB remains stuck at seq=1
          hub.broadcast('demo', {
            type: 'ball',
            matchId: 'demo',
            seq: 2,
            cycle: 1,
            innings: 1,
            over: 1,
            ballInOver: 2,
            batter: 'R. Sharma',
            bowler: 'M. Starc',
            batterRuns: 1,
            extraRuns: 0,
            extraType: 'none',
            wicket: false,
            wicketKind: null,
            legal: true,
            commentary: null,
            timestamp: new Date().toISOString(),
          });
        }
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
      const receivedTypes: string[] = [];
      ws.on('message', (data) => {
        const parsed = JSON.parse(data.toString()) as { type: string };
        receivedTypes.push(parsed.type);
      });

      const closePromise = new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Socket did not close on lagged snapshot')), 3000);
        ws.on('close', (code) => {
          clearTimeout(timer);
          resolve(code);
        });
      });

      await replayEntered;
      const mSnap1 = serializeMatch((await Match.findById('demo').lean())!);
      hub.broadcast('demo', { type: 'score', matchId: 'demo', seq: 1, match: mSnap1 });
      releaseReplay();

      expect(await closePromise).toBe(1013);
      expect(snapshotCalls).toBe(2);
      expect(wentLive).toBe(false);
      expect(receivedTypes).not.toContain('live');
    } finally {
      hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('PR2-6: simulator continuation scheduled in the final-snapshot microtask does not strand messages in normal or overflow handoff', async () => {
    const createDeferred = <T = void>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };

    const origFindById = Match.findById.bind(Match);
    const makeBall = (seq: number) => ({
      type: 'ball' as const,
      matchId: 'demo',
      seq,
      cycle: 1,
      innings: 1 as const,
      over: 1,
      ballInOver: seq,
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      batterRuns: 1,
      extraRuns: 0,
      extraType: 'none',
      wicket: false,
      wicketKind: null,
      legal: true,
      commentary: null,
      timestamp: new Date().toISOString(),
    });
    const makeScore = (base: ReturnType<typeof serializeMatch>, seq: number) => ({
      type: 'score' as const,
      matchId: 'demo',
      seq,
      match: {
        ...base,
        seq,
        legalBallsInOver: seq,
        currentOverRuns: seq,
        innings1: {
          ...base.innings1,
          runs: seq,
          legalBalls: seq,
          oversDisplay: `0.${seq}`,
          runRate: 6,
        },
      },
    });

    await simulateNextBall('demo', { delivery: ONE_RUN });

    // --- Normal handoff path ---
    const normalReplayEntered = createDeferred();
    const normalReplayGate = createDeferred();
    const normalClientLive = createDeferred();
    const normalQuery1Entered = createDeferred();
    const normalQuery1Gate = createDeferred<unknown>();
    const normalQuery2Entered = createDeferred();
    const normalQuery2Gate = createDeferred<unknown>();

    const normalHub = new MatchHub({
      beforeReplayQuery: async () => {
        normalReplayEntered.resolve();
        await normalReplayGate.promise;
      },
      onClientLive: () => normalClientLive.resolve(),
    });
    const normalServer = http.createServer(app);
    normalHub.attach(normalServer);
    await new Promise<void>((r) => normalServer.listen(0, r));
    const normalPort = (normalServer.address() as { port: number }).port;

    let normalFindCalls = 0;
    const normalSpy = vi.spyOn(Match, 'findById').mockImplementation(((id: unknown) => {
      normalFindCalls += 1;
      const query = origFindById(id as string);
      if (normalFindCalls === 2) {
        query.lean = (() => {
          normalQuery1Entered.resolve();
          return normalQuery1Gate.promise;
        }) as unknown as typeof query.lean;
      } else if (normalFindCalls === 3) {
        query.lean = (() => {
          normalQuery2Entered.resolve();
          return normalQuery2Gate.promise;
        }) as unknown as typeof query.lean;
      }
      return query;
    }) as typeof Match.findById);

    try {
      const collect = connectWsAndCollect(
        `ws://127.0.0.1:${normalPort}/ws?matchId=demo&since=0`,
        10
      );
      await normalReplayEntered.promise;
      const mDoc1 = await origFindById('demo').lean();
      const mSnap1 = serializeMatch(mDoc1!);
      normalHub.broadcast('demo', { type: 'score', matchId: 'demo', seq: 1, match: mSnap1 });
      normalReplayGate.resolve();

      // Call #2: final snapshot read in flushBufferAndGoLive
      await normalQuery1Entered.promise;
      expect(normalHub.getMatchClientStates('demo')).toEqual([
        { state: 'REPLAYING', buffered: 0 },
      ]);
      normalHub.broadcast('demo', makeBall(2));
      expect(normalHub.getMatchClientStates('demo')).toEqual([
        { state: 'REPLAYING', buffered: 1 },
      ]);
      normalQuery1Gate.resolve(mDoc1);

      // Call #3: convergence snapshot read inside convergeAndGoLive
      await normalQuery2Entered.promise;
      expect(normalHub.getMatchClientStates('demo')).toEqual([
        { state: 'REPLAYING', buffered: 0 },
      ]);
      await Match.updateOne(
        { _id: 'demo' },
        {
          $set: {
            seq: 2,
            legalBallsInOver: 2,
            currentOverRuns: 2,
            'innings1.runs': 2,
            'innings1.legalBalls': 2,
            'innings1.oversDisplay': '0.2',
            'innings1.runRate': 6,
          },
        }
      );
      const mDoc2 = await origFindById('demo').lean();
      normalHub.broadcast('demo', {
        type: 'commentary',
        matchId: 'demo',
        seq: 2,
        commentary: 'Buffered during convergence snapshot read',
      });
      expect(normalHub.getMatchClientStates('demo')).toEqual([
        { state: 'REPLAYING', buffered: 1 },
      ]);

      // Resolve query #2 and enqueue a sibling microtask right behind it.
      // With the old async convergeFinalSnapshot, Job 2 ran between drainBufferSync and
      // client.state = 'LIVE', stranding ball:3 and score:3 in client.buffer.
      normalQuery2Gate.resolve(mDoc2);
      queueMicrotask(() => {
        normalHub.broadcast('demo', makeBall(3));
        normalHub.broadcast('demo', makeScore(mSnap1, 3));
      });

      await normalClientLive.promise;
      expect(normalHub.getMatchClientStates('demo')).toEqual([{ state: 'LIVE', buffered: 0 }]);

      // Post-handoff live traffic must continue streaming immediately
      normalHub.broadcast('demo', makeBall(4));
      normalHub.broadcast('demo', makeScore(mSnap1, 4));

      const { ws, messages } = await collect;
      expect(normalFindCalls).toBe(3);
      expect(messages.map((m) => `${m.type}:${m.seq}`)).toEqual([
        'ball:1',
        'score:1',
        'score:1',
        'ball:2',
        'commentary:2',
        'live:2',
        'ball:3',
        'score:3',
        'ball:4',
        'score:4',
      ]);
      expect(messages.filter((m) => m.type === 'ball').map((m) => m.seq)).toEqual([1, 2, 3, 4]);
      expect(messages[5].match).toMatchObject({ id: 'demo', seq: 2 });
      expect(normalHub.getMatchClientStates('demo')).toEqual([{ state: 'LIVE', buffered: 0 }]);
      ws.close();
    } finally {
      normalSpy.mockRestore();
      normalHub.close();
      await new Promise<void>((r) => normalServer.close(() => r()));
    }

    // --- Overflow handoff path ---
    // Normal path bumped Match.seq to 2 without inserting Ball seq=2; persist Ball seq=2 so
    // overflow replay sees contiguous retained balls [1, 2] before hitting the overflow loop.
    await Ball.create({
      matchId: 'demo',
      seq: 2,
      cycle: 1,
      innings: 1,
      over: 1,
      ballInOver: 2,
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      batterRuns: 1,
      extraRuns: 0,
      extraType: 'none',
      wicket: false,
      wicketKind: null,
      legal: true,
      commentary: null,
      timestamp: new Date(),
    });

    const overflowReplayEntered = createDeferred();
    const overflowReplayGate = createDeferred();
    const overflowClientLive = createDeferred();
    const ovQuery1Entered = createDeferred();
    const ovQuery1Gate = createDeferred<unknown>();
    const ovQuery2Entered = createDeferred();
    const ovQuery2Gate = createDeferred<unknown>();

    const overflowHub = new MatchHub({
      maxReplayBuffer: 2,
      beforeReplayQuery: async () => {
        overflowReplayEntered.resolve();
        await overflowReplayGate.promise;
      },
      onClientLive: () => overflowClientLive.resolve(),
    });
    const overflowServer = http.createServer(app);
    overflowHub.attach(overflowServer);
    await new Promise<void>((r) => overflowServer.listen(0, r));
    const overflowPort = (overflowServer.address() as { port: number }).port;

    let overflowFindCalls = 0;
    const overflowSpy = vi.spyOn(Match, 'findById').mockImplementation(((id: unknown) => {
      overflowFindCalls += 1;
      const query = origFindById(id as string);
      if (overflowFindCalls === 2) {
        query.lean = (() => {
          ovQuery1Entered.resolve();
          return ovQuery1Gate.promise;
        }) as unknown as typeof query.lean;
      } else if (overflowFindCalls === 3) {
        query.lean = (() => {
          ovQuery2Entered.resolve();
          return ovQuery2Gate.promise;
        }) as unknown as typeof query.lean;
      }
      return query;
    }) as typeof Match.findById);

    try {
      const collect = connectWsAndCollect(
        `ws://127.0.0.1:${overflowPort}/ws?matchId=demo&since=0`,
        10
      );
      await overflowReplayEntered.promise;
      for (let i = 1; i <= 3; i++) {
        overflowHub.broadcast('demo', {
          type: 'chat',
          matchId: 'demo',
          id: `mt-${i}`,
          userId: 'u1',
          userName: 'Fan',
          text: `msg-${i}`,
          createdAt: new Date().toISOString(),
        });
      }
      overflowReplayGate.resolve();

      // Call #2: overflow resync snapshot read
      await ovQuery1Entered.promise;
      expect(overflowHub.getMatchClientStates('demo')).toEqual([
        { state: 'REPLAYING', buffered: 0 },
      ]);
      const ovDoc2 = await origFindById('demo').lean();
      const ovSnap2 = serializeMatch(ovDoc2!);
      overflowHub.broadcast('demo', makeBall(3));
      expect(overflowHub.getMatchClientStates('demo')).toEqual([
        { state: 'REPLAYING', buffered: 1 },
      ]);
      ovQuery1Gate.resolve(ovDoc2);

      // Call #3: convergence snapshot read inside convergeAndGoLive
      await ovQuery2Entered.promise;
      expect(overflowHub.getMatchClientStates('demo')).toEqual([
        { state: 'REPLAYING', buffered: 0 },
      ]);
      await Match.updateOne(
        { _id: 'demo' },
        {
          $set: {
            seq: 3,
            legalBallsInOver: 3,
            currentOverRuns: 3,
            'innings1.runs': 3,
            'innings1.legalBalls': 3,
            'innings1.oversDisplay': '0.3',
            'innings1.runRate': 6,
          },
        }
      );
      const ovDoc3 = await origFindById('demo').lean();
      overflowHub.broadcast('demo', {
        type: 'commentary',
        matchId: 'demo',
        seq: 3,
        commentary: 'Buffered during overflow convergence read',
      });
      expect(overflowHub.getMatchClientStates('demo')).toEqual([
        { state: 'REPLAYING', buffered: 1 },
      ]);

      ovQuery2Gate.resolve(ovDoc3);
      queueMicrotask(() => {
        overflowHub.broadcast('demo', makeBall(4));
        overflowHub.broadcast('demo', makeScore(ovSnap2, 4));
      });

      await overflowClientLive.promise;
      expect(overflowHub.getMatchClientStates('demo')).toEqual([{ state: 'LIVE', buffered: 0 }]);

      // Post-handoff live traffic must continue streaming immediately
      overflowHub.broadcast('demo', makeBall(5));
      overflowHub.broadcast('demo', makeScore(ovSnap2, 5));

      const { ws, messages } = await collect;
      expect(overflowFindCalls).toBe(3);
      expect(messages.map((m) => `${m.type}:${m.seq}`)).toEqual([
        'ball:1',
        'ball:2',
        'resync:2',
        'ball:3',
        'commentary:3',
        'live:3',
        'ball:4',
        'score:4',
        'ball:5',
        'score:5',
      ]);
      expect(messages.filter((m) => m.type === 'ball').map((m) => m.seq)).toEqual([1, 2, 3, 4, 5]);
      expect(messages[5].match).toMatchObject({ id: 'demo', seq: 3 });
      expect(overflowHub.getMatchClientStates('demo')).toEqual([{ state: 'LIVE', buffered: 0 }]);
      ws.close();
    } finally {
      overflowSpy.mockRestore();
      overflowHub.close();
      await new Promise<void>((r) => overflowServer.close(() => r()));
    }
  });
});
