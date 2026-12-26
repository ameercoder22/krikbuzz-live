import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { WebSocket } from 'ws';

const generateJson = vi.hoisted(() => vi.fn());
vi.mock('../../src/services/ai/gemini.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/ai/gemini.js')>()),
  generateJson,
}));

import { createApp } from '../../src/app.js';
import { seedInitialData } from '../../src/db/seed.js';
import { ChatMessage } from '../../src/models/ChatMessage.js';
import { User } from '../../src/models/User.js';
import { chatLimiter } from '../../src/routes/chat.js';
import { AiUnavailableError } from '../../src/services/ai/gemini.js';
import { matchHub } from '../../src/services/realtime/hub.js';

let replSet: MongoMemoryReplSet;
let server: http.Server;
const app = createApp();
const CHAT = '/api/matches/demo/chat';

async function createFan(name = 'Asha') {
  const res = await request(app)
    .post('/api/auth/signup')
    .send({ email: `${name.toLowerCase()}-${Date.now()}@example.com`, password: 'password123', name });
  expect(res.status).toBe(201);
  return { token: res.body.token as string, id: res.body.user.id as string };
}

function send(token: string, text: unknown) {
  return request(app).post(CHAT).set('Authorization', `Bearer ${token}`).send({ text });
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(replSet.getUri());
  await seedInitialData();
  server = http.createServer(app);
  matchHub.attach(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterAll(async () => {
  matchHub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await mongoose.disconnect();
  await replSet.stop();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  generateJson.mockReset().mockResolvedValue({ allowed: true });
  chatLimiter.reset();
  await Promise.all([ChatMessage.deleteMany({}), User.deleteMany({ role: 'fan' })]);
});

describe('Milestone 5: fan chat', () => {
  it('saves a message and delivers it to a connected fan over WebSocket', async () => {
    const fan = await createFan();
    const { port } = server.address() as AddressInfo;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const received: Array<Record<string, unknown>> = [];
    ws.on('message', (raw) => received.push(JSON.parse(raw.toString())));
    await vi.waitFor(() => expect(received.some((m) => m.type === 'live')).toBe(true));

    const res = await send(fan.token, '  What a shot!  ');
    expect(res.status).toBe(201);
    expect(res.body.message).toMatchObject({
      type: 'chat',
      matchId: 'demo',
      userId: fan.id,
      userName: 'Asha',
      text: 'What a shot!',
    });
    await vi.waitFor(() =>
      expect(received.find((m) => m.type === 'chat')).toEqual(res.body.message)
    );
    ws.close();
    expect(await ChatMessage.countDocuments()).toBe(1);
  });

  it('requires login', async () => {
    expect((await request(app).post(CHAT).send({ text: 'hi' })).status).toBe(401);
    expect(await ChatMessage.countDocuments()).toBe(0);
  });

  it('rejects empty, missing and too long text without using up the rate limit', async () => {
    const fan = await createFan();
    for (const bad of ['', '   ', undefined, 42, 'x'.repeat(281)]) {
      expect((await send(fan.token, bad)).status).toBe(400);
    }
    expect(generateJson).not.toHaveBeenCalled();
    expect((await send(fan.token, 'x'.repeat(280))).status).toBe(201);
  });

  it('returns 404 for an unknown match', async () => {
    const fan = await createFan();
    const post = await request(app)
      .post('/api/matches/nope/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'hi' });
    expect(post.status).toBe(404);
    expect((await request(app).get('/api/matches/nope/chat')).status).toBe(404);
  });

  it('returns 429 for the 6th message in 10 s, before moderation, and only for that fan', async () => {
    const fan = await createFan('Asha');
    const other = await createFan('Bilal');
    for (let i = 1; i <= 5; i++) expect((await send(fan.token, `message ${i}`)).status).toBe(201);

    const sixth = await send(fan.token, 'message 6');
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers['retry-after'])).toBeGreaterThan(0);
    expect(generateJson).toHaveBeenCalledTimes(5);
    expect(await ChatMessage.countDocuments()).toBe(5);
    expect((await send(other.token, 'hello')).status).toBe(201);
  });

  it('blocks abuse locally with 422, without saving, broadcasting or calling Gemini', async () => {
    const broadcast = vi.spyOn(matchHub, 'broadcast');
    const fan = await createFan();
    expect((await send(fan.token, 'you are a f.u.c.k.i.n.g idiot')).status).toBe(422);
    expect(generateJson).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ChatMessage.countDocuments()).toBe(0);
  });

  it('returns 422 when Gemini says the message is not allowed', async () => {
    const broadcast = vi.spyOn(matchHub, 'broadcast');
    generateJson.mockResolvedValue({ allowed: false });
    const fan = await createFan();
    expect((await send(fan.token, 'a subtle insult')).status).toBe(422);
    expect(broadcast).not.toHaveBeenCalled();
    expect(await ChatMessage.countDocuments()).toBe(0);
  });

  it('asks a second model when the first one fails, and obeys its verdict', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { token } = await createFan();
    generateJson
      .mockRejectedValueOnce(new AiUnavailableError('timed out'))
      .mockResolvedValueOnce({ allowed: false });
    expect((await send(token, 'a subtle insult')).status).toBe(422);
    expect(generateJson).toHaveBeenCalledTimes(2);
    expect(generateJson.mock.calls[1][0].model).not.toBe(generateJson.mock.calls[0][0].model);
  });

  it('falls back to the blocklist when Gemini is unavailable', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    generateJson.mockRejectedValue(new AiUnavailableError('timed out'));
    const fan = await createFan();
    expect((await send(fan.token, 'great over')).status).toBe(201);
    expect((await send(fan.token, 'fuck off')).status).toBe(422);
    expect(await ChatMessage.countDocuments()).toBe(1);
  });

  it('returns the latest 50 messages, oldest first, without login', async () => {
    const userId = new mongoose.Types.ObjectId();
    await ChatMessage.insertMany(
      Array.from({ length: 55 }, (_, i) => ({
        matchId: 'demo',
        userId,
        userName: 'Asha',
        text: `m${i}`,
        createdAt: new Date(1_800_000_000_000 + i * 1000),
      }))
    );
    const res = await request(app).get(CHAT);
    expect(res.status).toBe(200);
    expect(res.body.messages.map((m: { text: string }) => m.text)).toEqual(
      Array.from({ length: 50 }, (_, i) => `m${i + 5}`)
    );
  });
});
