import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { WebSocket } from 'ws';
import { createApp } from '../../src/app.js';
import { loadEnv, env } from '../../src/config/env.js';
import { seedInitialData } from '../../src/db/seed.js';
import { User } from '../../src/models/User.js';
import { Match } from '../../src/models/Match.js';
import { Ball } from '../../src/models/Ball.js';
import { SimulatorLease } from '../../src/models/SimulatorLease.js';
import { acquireLease, LeaseNotHeldError, releaseLease } from '../../src/services/lease.js';
import {
  demoSimulator,
  simulateNextBall,
  SimulatorRunner,
} from '../../src/services/simulator.js';
import { MatchHub } from '../../src/services/realtime/hub.js';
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
  await seedInitialData();
});

describe('Deploy Prep: Production Env Validation, Static Hook, Lease & Fencing, Shutdown', () => {
  it('enforces strict production env validation without printing secret values', () => {
    const badSecret = 'super-short-secret-value';
    let caught = '';
    try {
      loadEnv({
        NODE_ENV: 'production',
        MONGO_URI: 'mongodb+srv://user:pass@cluster.example.net/prod',
        JWT_SECRET: badSecret,
        ADMIN_EMAIL: 'admin@example.com',
        ADMIN_PASSWORD: 'change-me-admin-password',
        BALL_INTERVAL_MS: '3000',
      });
    } catch (err) {
      caught = (err as Error).message;
    }

    expect(caught).toContain('JWT_SECRET');
    expect(caught).toContain('ADMIN_EMAIL');
    expect(caught).toContain('ADMIN_PASSWORD');
    expect(caught).toContain('BALL_INTERVAL_MS');
    expect(caught).not.toContain(badSecret);
    expect(caught).not.toContain('change-me-admin-password');

    const valid = loadEnv({
      NODE_ENV: 'production',
      MONGO_URI: 'mongodb+srv://cluster.mongodb.net/krikbuzz_prod',
      JWT_SECRET: 'a-very-strong-production-jwt-secret-key-64-chars-long-0123456789',
      ADMIN_EMAIL: 'ops@krikbuzz.live',
      ADMIN_PASSWORD: 'StrongProdPassword!987',
      BALL_INTERVAL_MS: '2500',
    });
    expect(valid.NODE_ENV).toBe('production');
    expect(valid.BALL_INTERVAL_MS).toBe(2500);
  });

  it('serves plain landing response when client dist is missing and SPA fallback when present', async () => {
    const noClientApp = createApp(undefined, path.join(os.tmpdir(), 'nonexistent-krikbuzz-client'));
    const rootRes = await request(noClientApp).get('/');
    expect(rootRes.status).toBe(200);
    expect(rootRes.text).toContain('Krikbuzz Live');

    const healthRes = await request(noClientApp).get('/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body).toEqual({ status: 'ok' });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'krikbuzz-client-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'index.html'), '<!doctype html><html><body>SPA</body></html>');
      const spaApp = createApp(undefined, tmpDir);

      const spaRes = await request(spaApp).get('/matches/demo');
      expect(spaRes.status).toBe(200);
      expect(spaRes.text).toContain('SPA');

      const apiHealth = await request(spaApp).get('/api/health');
      expect(apiHealth.status).toBe(200);
      expect(apiHealth.body).toEqual({ status: 'ok' });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('two simulator instances produce no duplicate or skipped seq and only the lease holder writes', async () => {
    const runnerA = new SimulatorRunner('demo', {
      ownerId: 'owner-A',
      leaseTtlMs: 2000,
      renewIntervalMs: 100,
      ballIntervalMs: 30,
      allowInTest: true,
    });
    const runnerB = new SimulatorRunner('demo', {
      ownerId: 'owner-B',
      leaseTtlMs: 2000,
      renewIntervalMs: 100,
      ballIntervalMs: 30,
      allowInTest: true,
    });

    try {
      const [leaseA, leaseB] = await Promise.all([runnerA.tryAcquire(), runnerB.tryAcquire()]);
      const winners = [leaseA, leaseB].filter(Boolean);
      expect(winners).toHaveLength(1);

      const holder = leaseA ? runnerA : runnerB;
      const standby = leaseA ? runnerB : runnerA;

      // Standby cannot tick
      await expect(standby.tickOnce({ delivery: ONE_RUN })).rejects.toThrow(LeaseNotHeldError);

      // Holder ticks 4 times cleanly
      for (let i = 1; i <= 4; i++) {
        const res = await holder.tickOnce({ delivery: ONE_RUN });
        expect(res.ball.seq).toBe(i);
      }

      const balls = await Ball.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
      expect(balls.map((b) => b.seq)).toEqual([1, 2, 3, 4]);
    } finally {
      runnerA.stop();
      runnerB.stop();
    }
  });

  it('rejects a stale owner transaction via fencing token after takeover without writing', async () => {
    const leaseA = await acquireLease('demo', 'owner-A', 50);
    expect(leaseA?.fencingToken).toBe(1);

    // Wait for leaseA to expire and owner-B to take over
    await new Promise((r) => setTimeout(r, 80));
    const leaseB = await acquireLease('demo', 'owner-B', 5000);
    expect(leaseB?.ownerId).toBe('owner-B');
    expect(leaseB?.fencingToken).toBe(2);

    // Stale owner-A tries to write with its old fencing token
    await expect(
      simulateNextBall('demo', {
        delivery: ONE_RUN,
        lease: { ownerId: 'owner-A', fencingToken: 1 },
      })
    ).rejects.toThrow(LeaseNotHeldError);

    expect(await Ball.countDocuments({ matchId: 'demo' })).toBe(0);
    expect((await Match.findById('demo').lean())?.seq).toBe(0);

    // New owner-B succeeds with fencingToken 2
    const ok = await simulateNextBall('demo', {
      delivery: ONE_RUN,
      lease: { ownerId: 'owner-B', fencingToken: 2 },
    });
    expect(ok.ball.seq).toBe(1);
  });

  it('release allows immediate takeover and POST /simulate returns 409 when lease is not held', async () => {
    const adminToken = await getAdminToken();

    // Release any lease held by demoSimulator so another owner can take it immediately
    const leaseA = await acquireLease('demo', 'owner-A', 15_000);
    expect(leaseA?.fencingToken).toBe(1);

    // demoSimulator does not hold the lease -> POST /simulate returns 409
    const rejected = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(rejected.status).toBe(409);

    // Release owner-A -> demoSimulator immediately acquires with fencingToken 2
    const released = await releaseLease('demo', 'owner-A', 1);
    expect(released).toBe(true);

    const acquired = await demoSimulator.tryAcquire();
    expect(acquired?.fencingToken).toBe(2);

    const accepted = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(accepted.status).toBe(200);
    expect(accepted.body.ball.seq).toBe(1);
  });

  it('graceful hub close sends WebSocket close code 1001 to connected clients', async () => {
    const hub = new MatchHub();
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      await new Promise<void>((resolve) => ws.on('open', () => resolve()));

      const closeCodePromise = new Promise<number>((resolve) => {
        ws.on('close', (code) => resolve(code));
      });

      hub.close(1001, 'Server shutting down');
      expect(await closeCodePromise).toBe(1001);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
