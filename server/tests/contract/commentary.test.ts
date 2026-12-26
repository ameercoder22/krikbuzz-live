import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

const generateJson = vi.hoisted(() => vi.fn());
vi.mock('../../src/services/ai/gemini.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/ai/gemini.js')>()),
  generateJson,
  isGeminiConfigured: () => true,
}));

import { seedInitialData } from '../../src/db/seed.js';
import { Ball } from '../../src/models/Ball.js';
import { Match } from '../../src/models/Match.js';
import {
  backfillCommentary,
  buildFacts,
  CommentaryQueue,
  isGroundedLine,
  templateCommentary,
} from '../../src/services/ai/commentary.js';
import { AiUnavailableError } from '../../src/services/ai/gemini.js';
import { setBallCommittedListener, simulateNextBall } from '../../src/services/simulator.js';

let replSet: MongoMemoryReplSet;
let queue: CommentaryQueue;
let watching: number;
const broadcast = vi.fn();
const hub = { broadcast, getConnectedCount: () => watching };

interface PromptInput {
  input: { balls: Array<{ seq: number; batter: string; over: string }> };
}
const goodLine = (b: { batter: string }) => `${b.batter} plays it with real confidence.`;
const writeGoodLines = async (req: PromptInput) => ({
  lines: req.input.balls.map((b) => ({ seq: b.seq, text: goodLine(b) })),
});

const bowl = (batterRuns = 4, wicket = false) =>
  simulateNextBall('demo', {
    delivery: {
      batterRuns, extraRuns: 0, extraType: 'none', wicket, wicketKind: wicket ? 'bowled' : null,
    },
  });
const storedLines = async () =>
  (await Ball.find({ matchId: 'demo' }).sort({ seq: 1 }).lean()).map((b) => b.commentary);

function useQueue(options = {}) {
  queue = new CommentaryQueue({ hub, minCallIntervalMs: 0, ...options });
  setBallCommittedListener((ball, match) => queue.enqueue(ball, match));
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(replSet.getUri());
});

afterAll(async () => {
  setBallCommittedListener(null);
  await queue.stop();
  await mongoose.disconnect();
  await replSet.stop();
});

beforeEach(async () => {
  await queue?.stop();
  vi.restoreAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  generateJson.mockReset().mockImplementation(writeGoodLines);
  broadcast.mockReset();
  watching = 1;
  await Promise.all([Match.deleteMany({}), Ball.deleteMany({})]);
  await seedInitialData();
  useQueue();
});

describe('Milestone 6: ball commentary', () => {
  it('saves the AI line once and broadcasts it with the ball seq', async () => {
    const { ball } = await bowl();
    await vi.waitFor(() => expect(broadcast).toHaveBeenCalledTimes(1));
    const commentary = goodLine(ball);
    expect(broadcast).toHaveBeenCalledWith('demo', {
      type: 'commentary', matchId: 'demo', seq: ball.seq, commentary,
    });
    expect(await storedLines()).toEqual([commentary]);

    queue.enqueue(ball, (await Match.findById('demo').lean())!);
    await vi.waitFor(() => expect(generateJson).toHaveBeenCalledTimes(2));
    await queue.idle();
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it('never delays balls while Gemini is slow, then writes the waiting balls in one call', async () => {
    let release!: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    generateJson.mockImplementationOnce(async (req: PromptInput) => {
      await slow;
      return writeGoodLines(req);
    });
    await bowl();
    await vi.waitFor(() => expect(generateJson).toHaveBeenCalledTimes(1));
    await bowl();
    await bowl();
    expect((await Match.findById('demo').lean())?.seq).toBe(3);
    expect(broadcast).not.toHaveBeenCalled();

    release();
    await vi.waitFor(() => expect(broadcast).toHaveBeenCalledTimes(3));
    expect(generateJson).toHaveBeenCalledTimes(2);
    // Each ball gets one line. Two calls may finish in either order; fans match lines to balls by seq.
    expect(broadcast.mock.calls.map(([, m]) => m.seq).sort()).toEqual([1, 2, 3]);
  });

  it('uses the template without calling Gemini when nobody is watching', async () => {
    watching = 0;
    const { ball } = await bowl();
    await vi.waitFor(() => expect(broadcast).toHaveBeenCalledTimes(1));
    expect(generateJson).not.toHaveBeenCalled();
    expect(await storedLines()).toEqual([templateCommentary(ball)]);
  });

  it('uses the template when Gemini fails or its daily cap is reached', async () => {
    generateJson.mockRejectedValue(new AiUnavailableError('daily commentary cap reached'));
    const { ball } = await bowl();
    await vi.waitFor(() => expect(broadcast).toHaveBeenCalledTimes(1));
    expect(await storedLines()).toEqual([templateCommentary(ball)]);
  });

  it('replaces only the line that invents a number', async () => {
    generateJson.mockImplementation(async (req: PromptInput) => ({
      lines: req.input.balls.map((b) => ({
        seq: b.seq,
        text: b.seq !== 2 ? goodLine(b) : `${b.batter} brings up 73 runs.`,
      })),
    }));
    const first = await bowl();
    const second = await bowl();
    await vi.waitFor(() => expect(broadcast).toHaveBeenCalledTimes(2));
    expect(await storedLines()).toEqual([goodLine(first.ball), templateCommentary(second.ball)]);
  });

  it('keeps a bounded queue and gives waiting balls a template on shutdown', async () => {
    useQueue({ minCallIntervalMs: 60_000, maxPending: 2 });
    await bowl();
    await vi.waitFor(() => expect(broadcast).toHaveBeenCalledTimes(1));
    for (let i = 0; i < 4; i++) await bowl();
    await queue.idle();
    expect(broadcast).toHaveBeenCalledTimes(3);
    await queue.stop();
    expect((await storedLines()).every((line) => line !== null)).toBe(true);
    expect(generateJson).toHaveBeenCalledTimes(1);
  });

  it('a throwing listener does not fail the ball', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    setBallCommittedListener(() => {
      throw new Error('boom');
    });
    expect((await bowl()).match.seq).toBe(1);
  });

  it('backfills missing lines at startup without changing existing ones', async () => {
    setBallCommittedListener(null);
    await bowl();
    await bowl();
    await Ball.updateOne({ seq: 1 }, { $set: { commentary: 'kept' } });
    expect(await backfillCommentary('demo')).toBe(1);
    expect((await storedLines())[0]).toBe('kept');
    expect(await backfillCommentary('demo')).toBe(0);
  });

  it('shows the model only that ball and the score after it', async () => {
    const { ball, match } = await bowl(4);
    expect(buildFacts(ball, match)).toEqual({
      seq: 1,
      over: '1.1',
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      result: '4 runs off the bat',
      battingTeam: 'India',
      scoreAfter: '4/0',
    });
    expect(buildFacts(ball, { ...match, cycle: 2 } as typeof match).scoreAfter).toBeUndefined();
  });

  it('accepts only lines supported by the ball data', async () => {
    const four = await bowl(4);
    const fourFacts = buildFacts(four.ball, four.match);
    const ok = (text: string) => isGroundedLine(text, four.ball, fourFacts);
    expect(ok('Sharma cracks Starc away for four!')).toBe(true);
    expect(ok('R. Sharma finds the rope, and India are 4/0 in over 1.1')).toBe(true);
    for (const bad of [
      '',
      'Sharma for four.\nWhat a shot!',
      'x'.repeat(161),
      'Sharma hits it at 142 kph for four',
      'Sharma smashes it for six',
      'Sharma reaches fifty with that boundary',
      'A second boundary for Sharma',
      'Four more for Sharma, that is back-to-back boundaries',
      'Kohli applauds as Sharma finds the gap',
      'Sharma is dismissed by Starc',
      'Sharma drives it through the covers for four',
      'Sharma flicks it to square leg for four',
      'Sharma sweeps to the leg side for four',
      'Sharma lofts it over extra cover for four',
      'Sharma drives it straight down the ground for four',
      'Sharma lofts Starc over long on for four',
      'Sharma pushes Starc past mid off for four',
      'Sharma is bowled by Starc.',
      'Sharma scores zero runs off Starc.',
      'Sharma scores 0 runs off Starc.',
      'Sharma takes 1 run off Starc.',
      'Dot ball from Starc to Sharma.',
      'Sharma plays a dot-ball off Starc.',
    ]) {
      expect(ok(bad), bad).toBe(false);
    }

    const single = await bowl(1);
    expect(isGroundedLine('Sharma finds the boundary off Starc.', single.ball, buildFacts(single.ball, single.match))).toBe(false);

    const out = await bowl(0, true);
    const outFacts = buildFacts(out.ball, out.match);
    expect(isGroundedLine('Starc knocks him over, bowled!', out.ball, outFacts)).toBe(true);
    expect(isGroundedLine('Caught in the deep off Starc!', out.ball, outFacts)).toBe(false);

    expect(isGroundedLine('Sharma is caught off Starc!', out.ball, outFacts)).toBe(false);
    const caughtLine = (text: string) =>
      isGroundedLine(text, { ...(four.ball as unknown as { toObject(): typeof four.ball }).toObject(), batterRuns: 0, extraRuns: 0, wicket: true, wicketKind: 'caught' } as typeof four.ball, fourFacts);
    expect(caughtLine('Sharma is caught off Starc!')).toBe(true);
    expect(caughtLine('Sharma is caught behind off Starc!')).toBe(false);
  });

  it('template lines always pass the same check, for every kind of ball', async () => {
    const { ball, match } = await bowl();
    const kinds = [
      ...[0, 1, 2, 3, 4, 6].map((batterRuns) => ({ batterRuns, extraRuns: 0, extraType: 'none' as const })),
      { batterRuns: 0, extraRuns: 1, extraType: 'wide' as const },
      { batterRuns: 1, extraRuns: 1, extraType: 'noball' as const },
      { batterRuns: 0, extraRuns: 1, extraType: 'bye' as const },
      { batterRuns: 0, extraRuns: 1, extraType: 'legbye' as const },
    ].map((k) => ({ ...k, wicket: false, wicketKind: null as string | null }));
    for (const wicketKind of ['bowled', 'caught', 'lbw']) {
      kinds.push({ batterRuns: 0, extraRuns: 0, extraType: 'none', wicket: true, wicketKind });
    }
    const base = (ball as unknown as { toObject(): typeof ball }).toObject();
    for (const kind of kinds) {
      for (let seq = 1; seq <= 6; seq++) {
        const b = { ...base, ...kind, seq };
        const line = templateCommentary(b);
        expect(isGroundedLine(line, b, buildFacts(b, match)), line).toBe(true);
      }
    }
  });
});
