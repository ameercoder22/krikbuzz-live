import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../../src/app.js';
import { seedInitialData } from '../../src/db/seed.js';
import { requireAuth, requireRole, type AuthRequest } from '../../src/middleware/auth.js';
import { env, loadEnv } from '../../src/config/env.js';
import { User } from '../../src/models/User.js';
import { Match } from '../../src/models/Match.js';

let mongod: MongoMemoryServer;

const app = createApp((testApp) => {
  // Mount a test-only admin route to verify server-side role enforcement
  testApp.get('/api/_test/admin-only', requireAuth, requireRole('admin'), (req: AuthRequest, res) => {
    res.json({ ok: true, user: req.user });
  });
});

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) {
    await mongod.stop();
  }
});

beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Match.deleteMany({})]);
  await seedInitialData();
});

describe('Milestone 1: Env, Health, Auth & Roles, Matches', () => {
  it('defaults BALL_RETENTION_HOURS to 1 and validates env', () => {
    const defaults = loadEnv({ MONGO_URI: 'mongodb://127.0.0.1:27017/test' });
    expect(defaults.BALL_RETENTION_HOURS).toBe(1);
    expect(defaults.JWT_EXPIRES_IN).toBe('7d');
    expect(
      loadEnv({ MONGO_URI: 'mongodb://127.0.0.1:27017/test', JWT_EXPIRES_IN: '.5h' }).JWT_EXPIRES_IN
    ).toBe('.5h');
    expect(
      loadEnv({ MONGO_URI: 'mongodb://127.0.0.1:27017/test', JWT_EXPIRES_IN: '0.5h' }).JWT_EXPIRES_IN
    ).toBe('0.5h');
    expect(() => loadEnv({})).toThrow(/MONGO_URI is required/);
    expect(() =>
      loadEnv({ MONGO_URI: 'mongodb://127.0.0.1:27017/test', JWT_SECRET: 'short' })
    ).toThrow(/JWT_SECRET/);
    expect(() =>
      loadEnv({ MONGO_URI: 'mongodb://127.0.0.1:27017/test', JWT_EXPIRES_IN: 'not-a-duration' })
    ).toThrow(/JWT_EXPIRES_IN/);
    expect(() =>
      loadEnv({ MONGO_URI: 'mongodb://127.0.0.1:27017/test', JWT_EXPIRES_IN: '0d' })
    ).toThrow(/JWT_EXPIRES_IN/);
    expect(() =>
      loadEnv({ MONGO_URI: 'mongodb://127.0.0.1:27017/test', JWT_EXPIRES_IN: '.0h' })
    ).toThrow(/JWT_EXPIRES_IN/);
    expect(() =>
      loadEnv({ MONGO_URI: 'mongodb://127.0.0.1:27017/test', JWT_EXPIRES_IN: '-5h' })
    ).toThrow(/JWT_EXPIRES_IN/);
  });

  it('GET /api/health returns { status: "ok" }', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('POST /api/auth/signup creates a fan even if role=admin is sent, and rejects duplicates', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      email: 'Fan@Example.com',
      password: 'password123',
      name: 'Test Fan',
      role: 'admin',
    });

    expect(res.status).toBe(201);
    expect(res.body.token).toBeTypeOf('string');
    expect(res.body.user).toMatchObject({
      email: 'fan@example.com',
      name: 'Test Fan',
      role: 'fan',
    });
    expect(res.body.user.passwordHash).toBeUndefined();

    const dup = await request(app).post('/api/auth/signup').send({
      email: 'fan@example.com',
      password: 'password123',
      name: 'Duplicate Fan',
    });
    expect(dup.status).toBe(409);
  });

  it('POST /api/auth/login authenticates fan and seeded admin, rejects bad credentials', async () => {
    await request(app).post('/api/auth/signup').send({
      email: 'user@example.com',
      password: 'password123',
      name: 'Regular Fan',
    });

    const fanLogin = await request(app).post('/api/auth/login').send({
      email: 'user@example.com',
      password: 'password123',
    });
    expect(fanLogin.status).toBe(200);
    expect(fanLogin.body.user.role).toBe('fan');

    const adminLogin = await request(app).post('/api/auth/login').send({
      email: env.ADMIN_EMAIL,
      password: env.ADMIN_PASSWORD,
    });
    expect(adminLogin.status).toBe(200);
    expect(adminLogin.body.user.role).toBe('admin');

    const badLogin = await request(app).post('/api/auth/login').send({
      email: 'user@example.com',
      password: 'wrong-password',
    });
    expect(badLogin.status).toBe(401);
  });

  it('enforces Bearer token auth and admin role on the server', async () => {
    const noAuth = await request(app).get('/api/_test/admin-only');
    expect(noAuth.status).toBe(401);

    const badAuth = await request(app)
      .get('/api/_test/admin-only')
      .set('Authorization', 'Bearer invalid.token.here');
    expect(badAuth.status).toBe(401);

    const signup = await request(app).post('/api/auth/signup').send({
      email: 'fan2@example.com',
      password: 'password123',
      name: 'Fan Two',
    });
    const fanToken = signup.body.token as string;

    const fanMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(fanMe.status).toBe(200);
    expect(fanMe.body.user.role).toBe('fan');

    const fanAdmin = await request(app)
      .get('/api/_test/admin-only')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(fanAdmin.status).toBe(403);

    const adminLogin = await request(app).post('/api/auth/login').send({
      email: env.ADMIN_EMAIL,
      password: env.ADMIN_PASSWORD,
    });
    const adminToken = adminLogin.body.token as string;

    const adminOk = await request(app)
      .get('/api/_test/admin-only')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminOk.status).toBe(200);
    expect(adminOk.body.user.role).toBe('admin');
  });

  it('GET /api/matches returns the seeded demo match', async () => {
    const res = await request(app).get('/api/matches');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.matches)).toBe(true);
    expect(res.body.matches).toHaveLength(1);
    expect(res.body.matches[0]).toMatchObject({
      id: 'demo',
      status: 'live',
      seq: 0,
      cycle: 1,
      innings: 1,
      over: 1,
      oldestRetainedSeq: 1,
    });
  });
});
