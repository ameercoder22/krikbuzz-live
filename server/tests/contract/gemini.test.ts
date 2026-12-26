import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { z } from 'zod';
import { DEFAULT_GEMINI_MODEL, env, loadEnv } from '../../src/config/env.js';
import { AiUsage } from '../../src/models/AiUsage.js';
import { takeDailyBudget } from '../../src/services/ai/budget.js';
import { generateJson, resetGeminiState } from '../../src/services/ai/gemini.js';

let replSet: MongoMemoryReplSet;
const original = { ...env };
const originalFetch = global.fetch;
const fetchMock = vi.fn();

const ask = () =>
  generateJson({
    purpose: 'moderation',
    system: 'rules',
    input: { message: 'hello' },
    responseSchema: { type: 'OBJECT' },
    validate: z.object({ allowed: z.boolean() }),
  });

function reply(text: string, status = 200): Response {
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status });
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(replSet.getUri());
  await AiUsage.init();
});

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

beforeEach(async () => {
  await AiUsage.deleteMany({});
  Object.assign(env, { GEMINI_API_KEY: 'test-key', GEMINI_MODEL: DEFAULT_GEMINI_MODEL });
  resetGeminiState();
  fetchMock.mockReset().mockImplementation(async () => reply('{"allowed":true}'));
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  Object.assign(env, original);
  resetGeminiState();
  global.fetch = originalFetch;
  vi.useRealTimers();
});

describe('daily AI budgets', () => {
  it('never exceeds the cap under parallel calls, separates purposes and resets each UTC day', async () => {
    const day = new Date('2026-12-27T23:59:59Z');
    const results = await Promise.all(
      Array.from({ length: 12 }, () => takeDailyBudget('commentary', day, 5))
    );
    expect(results.filter(Boolean)).toHaveLength(5);
    expect(await takeDailyBudget('commentary', day, 5)).toBe(false);
    expect(await takeDailyBudget('moderation', day, 5)).toBe(true);
    expect(await takeDailyBudget('commentary', new Date('2026-12-28T00:00:00Z'), 5)).toBe(true);
    expect(await takeDailyBudget('qa', day, 0)).toBe(false);
  });
});

describe('Gemini client', () => {
  it('returns validated JSON and keeps the key out of the URL and body', async () => {
    await expect(ask()).resolves.toEqual({ allowed: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain(DEFAULT_GEMINI_MODEL);
    expect(url + String(init.body)).not.toContain('test-key');
  });

  it('makes no call without a key or once the daily cap is used', async () => {
    env.GEMINI_API_KEY = '';
    await expect(ask()).rejects.toThrow('no API key');
    env.GEMINI_API_KEY = 'test-key';
    env.GEMINI_MODERATION_DAILY_CAP = 1;
    await ask();
    await expect(ask()).rejects.toThrow('cap reached');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['not json', 'not valid JSON'],
    ['{"allowed":"yes"}', 'did not match the schema'],
    ['', 'not valid JSON'],
  ])('rejects output %j', async (text, message) => {
    fetchMock.mockResolvedValue(reply(text));
    await expect(ask()).rejects.toThrow(message);
  });

  it('falls back to the default model when the configured one is gone', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    env.GEMINI_MODEL = 'gemini-2.5-flash-lite';
    resetGeminiState();
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('2.5') ? new Response('{}', { status: 404 }) : reply('{"allowed":true}')
    );
    await expect(ask()).resolves.toEqual({ allowed: true });
    await ask();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('stops calling for a short time after a 429', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 429 }));
    await expect(ask()).rejects.toThrow('HTTP 429');
    await expect(ask()).rejects.toThrow('cooling down');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up after 3 seconds', async () => {
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    const started = Date.now();
    await expect(ask()).rejects.toThrow('timed out');
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it('uses the default model when GEMINI_MODEL is blank', () => {
    expect(loadEnv({ MONGO_URI: 'mongodb://x', GEMINI_MODEL: '' }).GEMINI_MODEL).toBe(
      DEFAULT_GEMINI_MODEL
    );
  });
});
