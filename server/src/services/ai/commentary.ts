import { z } from 'zod';
import { Ball, type IBall } from '../../models/Ball.js';
import type { IMatch } from '../../models/Match.js';
import { matchHub, type MatchHub } from '../realtime/hub.js';
import {
  TEAM_A_BATTERS,
  TEAM_A_BOWLERS,
  TEAM_B_BATTERS,
  TEAM_B_BOWLERS,
} from '../scoring.js';
import { generateJson, isGeminiConfigured } from './gemini.js';

const MAX_LINE_LENGTH = 160;

type BallData = Pick<
  IBall,
  | 'matchId' | 'seq' | 'cycle' | 'innings' | 'over' | 'ballInOver' | 'batter' | 'bowler'
  | 'batterRuns' | 'extraRuns' | 'extraType' | 'wicket' | 'wicketKind'
>;

/** Everything the model is allowed to know about one ball. */
export interface BallFacts {
  seq: number;
  over: string;
  batter: string;
  bowler: string;
  result: string;
  battingTeam?: string;
  scoreAfter?: string;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function describeResult(b: BallData): string {
  if (b.wicket) return `wicket, ${b.wicketKind ?? 'out'}`;
  switch (b.extraType) {
    case 'wide':
      return `wide, ${plural(b.extraRuns, 'extra run')}`;
    case 'noball':
      return `no-ball, ${plural(b.extraRuns, 'extra run')} and ${plural(b.batterRuns, 'run')} off the bat`;
    case 'bye':
      return plural(b.extraRuns, 'bye');
    case 'legbye':
      return plural(b.extraRuns, 'leg-bye');
    default:
      return b.batterRuns === 0 ? 'dot ball, no run' : `${plural(b.batterRuns, 'run')} off the bat`;
  }
}

export function buildFacts(b: BallData, match: IMatch): BallFacts {
  const facts: BallFacts = {
    seq: b.seq,
    over: `${b.over}.${b.ballInOver}`,
    batter: b.batter,
    bowler: b.bowler,
    result: describeResult(b),
  };
  // The ball that ends a match already moves Match to the next cycle, so its score is gone.
  if (match.cycle === b.cycle) {
    const innings = b.innings === 1 ? match.innings1 : match.innings2;
    facts.battingTeam = b.innings === 1 ? match.teamA : match.teamB;
    facts.scoreAfter = `${innings.runs}/${innings.wickets}`;
  }
  return facts;
}

/** Deterministic line used when Gemini is not used or its line is rejected. */
export function templateCommentary(b: BallData): string {
  const { batter, bowler } = b;
  const pick = (lines: string[]) => lines[b.seq % lines.length];
  if (b.wicket) {
    const how = b.wicketKind === 'lbw' ? 'trapped lbw' : (b.wicketKind ?? 'dismissed');
    return pick([
      `OUT! ${batter} is ${how}, and ${bowler} has the breakthrough.`,
      `Big wicket! ${bowler} strikes and ${batter} has to go, ${how}.`,
    ]);
  }
  switch (b.extraType) {
    case 'wide':
      return pick([`${bowler} strays wide and gives away an extra.`, `Wide called against ${bowler}.`]);
    case 'noball':
      return `No-ball from ${bowler}, and ${batter} adds ${plural(b.batterRuns, 'run')} off the bat.`;
    case 'bye':
      return `Past everyone! They run ${plural(b.extraRuns, 'bye')}.`;
    case 'legbye':
      return `Off the pads of ${batter}, and they take ${plural(b.extraRuns, 'leg-bye')}.`;
  }
  switch (b.batterRuns) {
    case 0:
      return pick([
        `Tight from ${bowler}, no run for ${batter}.`,
        `${batter} defends. Dot ball.`,
        `${bowler} keeps ${batter} quiet.`,
      ]);
    case 4:
      return pick([`FOUR! ${batter} finds the boundary off ${bowler}.`, `${batter} puts ${bowler} away for four.`]);
    case 6:
      return pick([`SIX! ${batter} launches ${bowler} over the ropes.`, `${batter} clears the boundary off ${bowler}. Six!`]);
    default:
      return pick([
        `${batter} works ${bowler} away for ${plural(b.batterRuns, 'run')}.`,
        `${plural(b.batterRuns, 'run')} to ${batter} off ${bowler}.`,
      ]);
  }
}

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, single: 1, two: 2, couple: 2, double: 2, three: 3, triple: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, twenty: 20, thirty: 30, forty: 40,
  fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, century: 100,
};
// Counts, milestones and field positions that one ball's data can never prove.
const UNPROVABLE =
  /\b(?:hat-?trick|half-century|milestone|partnership|(?:back-to-back|consecutive|successive)|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)|another|again|caught (?:behind|at|in|on)|slips?|mid[- ]?(?:on|off|wicket)|long[- ]?(?:on|off)|third man|point|gully|covers?|square|fine leg|(?:leg|off|on)[- ]?side|down the ground|midfield|straight)\b/i;
const WICKET_WORDS = /\b(?:wicket|dismiss\w*|lbw|stumped|caught|bowled|departs?|out!)/i;

const surname = (name: string) => name.split(' ').at(-1)!.toLowerCase();
const ALL_SURNAMES = new Set(
  [...TEAM_A_BATTERS, ...TEAM_A_BOWLERS, ...TEAM_B_BATTERS, ...TEAM_B_BOWLERS].map(surname)
);

/** True only if a model line is one short line that says nothing beyond that ball's data. */
export function isGroundedLine(text: string, b: BallData, facts: BallFacts): boolean {
  const line = text.trim();
  if (line.length === 0 || line.length > MAX_LINE_LENGTH || /[\r\n]/.test(line)) return false;

  const totalRuns = b.batterRuns + b.extraRuns;
  // Runs that may be claimed. Zero only counts when nothing was scored.
  const runValues = new Set([b.batterRuns, b.extraRuns, totalRuns].filter((n) => n > 0 || totalRuns === 0));

  const lower = line.toLowerCase();
  // The exact score and over may be quoted. Any other number must be this ball's runs.
  const numbers = lower.match(/\d+\/\d+|over \d+(?:\.\d+)?|\d+(?:\.\d+)?/g) ?? [];
  const quotable = new Set([facts.scoreAfter, facts.over, `over ${facts.over}`, `over ${b.over}`]);
  if (numbers.some((n) => !quotable.has(n) && !runValues.has(Number(n)))) return false;

  const tokens = lower.match(/[a-z]+/g) ?? [];
  // A number written as a word must describe this ball's runs.
  if (tokens.some((t) => Object.hasOwn(NUMBER_WORDS, t) && !runValues.has(NUMBER_WORDS[t]))) return false;
  if (UNPROVABLE.test(line)) return false;

  if (!b.wicket && WICKET_WORDS.test(line)) return false;
  if (b.wicket) {
    const otherKinds = ['bowled', 'caught', 'lbw', 'stumped', 'run out'].filter((k) => k !== b.wicketKind);
    if (otherKinds.some((k) => lower.includes(k))) return false;
  }
  if (b.batterRuns !== 6 && /\bmaximum\b/.test(lower)) return false;
  if (b.batterRuns < 4 && /\b(?:boundary|ropes?)\b/.test(lower)) return false;
  if (totalRuns > 0 && /\b(?:dot[- ]ball|no runs?|scoreless)\b/.test(lower)) return false;

  const involved = new Set([surname(b.batter), surname(b.bowler)]);
  return !tokens.some((t) => ALL_SURNAMES.has(t) && !involved.has(t));
}

const COMMENTARY_PROMPT = `You are a lively cricket commentator. The input is JSON with a "balls" list. Write one line for each ball.
Rules:
- Use only that ball's own data. Each line must stand alone and never mention other balls.
- 5 to 14 words, one punchy sentence. No filler, no emoji, no hashtags.
- Call players by surname. Name the batter, the bowler or both, and no other player.
- State the result correctly. Never invent a statistic, count, milestone, speed, shot direction, fielder or field position. For a catch, say only that the batter is caught.
- Only use a number if it is in that ball's data. Mention the score rarely.
- Vary the wording between lines.
Return every ball's seq with its text.`;

const linesSchema = z.object({
  lines: z.array(z.object({ seq: z.number().int(), text: z.string() })),
});

export interface CommentaryQueueOptions {
  hub?: Pick<MatchHub, 'broadcast' | 'getConnectedCount'>;
  /** Minimum time between Gemini calls: 8 a minute, under the free limit of 15. */
  minCallIntervalMs?: number;
  maxPending?: number;
}

interface Job {
  ball: BallData;
  facts: BallFacts;
}

/**
 * Writes one commentary line per ball without ever delaying the ball itself.
 *
 * enqueue() returns at once. Balls that arrive between two Gemini calls share the next call, which
 * is how every ball gets an AI line although balls come faster than the free tier allows calls.
 * With nobody watching, or when AI is unavailable, a template line is used instead.
 */
export class CommentaryQueue {
  private readonly hub: Pick<MatchHub, 'broadcast' | 'getConnectedCount'>;
  private readonly minCallIntervalMs: number;
  private readonly maxPending: number;
  private pending: Job[] = [];
  private timer: NodeJS.Timeout | null = null;
  private calling = false;
  private lastCallAt = 0;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(options: CommentaryQueueOptions = {}) {
    this.hub = options.hub ?? matchHub;
    this.minCallIntervalMs = options.minCallIntervalMs ?? 7500;
    this.maxPending = options.maxPending ?? 6;
  }

  enqueue(ball: BallData, match: IMatch): void {
    if (!isGeminiConfigured() || this.hub.getConnectedCount(ball.matchId) === 0) {
      this.track(this.publish(ball, templateCommentary(ball)));
      return;
    }
    this.pending.push({ ball, facts: buildFacts(ball, match) });
    if (this.pending.length > this.maxPending) {
      const oldest = this.pending.shift()!;
      this.track(this.publish(oldest.ball, templateCommentary(oldest.ball)));
    }
    this.schedule();
  }

  /** Resolves when all started work has finished. */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.all(this.inFlight);
  }

  /** Shutdown: waiting balls get a template line so none is left without commentary. */
  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const { ball } of this.pending.splice(0)) {
      this.track(this.publish(ball, templateCommentary(ball)));
    }
    await this.idle();
  }

  private schedule(): void {
    if (this.timer || this.calling || this.pending.length === 0) return;
    const wait = Math.max(0, this.lastCallAt + this.minCallIntervalMs - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      this.track(this.flush());
    }, wait);
  }

  private async flush(): Promise<void> {
    const jobs = this.pending.splice(0);
    if (jobs.length === 0) return;
    this.calling = true;
    this.lastCallAt = Date.now();
    let lines = new Map<number, string>();
    try {
      const result = await generateJson({
        purpose: 'commentary',
        system: COMMENTARY_PROMPT,
        input: { balls: jobs.map((j) => j.facts) },
        responseSchema: {
          type: 'OBJECT',
          properties: {
            lines: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: { seq: { type: 'INTEGER' }, text: { type: 'STRING' } },
                required: ['seq', 'text'],
              },
            },
          },
          required: ['lines'],
        },
        validate: linesSchema,
        maxOutputTokens: 80 * jobs.length + 50,
        temperature: 0.9,
      });
      lines = new Map(result.lines.map((l) => [l.seq, l.text.trim()]));
    } catch (err) {
      console.warn('Commentary used templates:', (err as Error).message);
    } finally {
      this.calling = false;
      this.schedule();
    }
    for (const { ball, facts } of jobs) {
      const line = lines.get(ball.seq);
      const text = line && isGroundedLine(line, ball, facts) ? line : templateCommentary(ball);
      await this.publish(ball, text);
    }
  }

  /** Saves only if the ball has no line yet, so one ball is never announced twice. */
  private async publish(ball: BallData, commentary: string): Promise<void> {
    const saved = await Ball.updateOne(
      { matchId: ball.matchId, seq: ball.seq, commentary: null },
      { $set: { commentary } }
    );
    if (saved.modifiedCount === 1) {
      this.hub.broadcast(ball.matchId, {
        type: 'commentary',
        matchId: ball.matchId,
        seq: ball.seq,
        commentary,
      });
    }
  }

  private track(work: Promise<void>): void {
    const guarded: Promise<void> = work
      .catch((err) => console.error('Commentary error:', err))
      .finally(() => this.inFlight.delete(guarded));
    this.inFlight.add(guarded);
  }
}

export const commentaryQueue = new CommentaryQueue();

/** On startup, gives a template line to stored balls that never got one (e.g. after a crash). */
export async function backfillCommentary(matchId: string): Promise<number> {
  const missing = await Ball.find({ matchId, commentary: null }).lean<IBall[]>();
  if (missing.length === 0) return 0;
  const result = await Ball.bulkWrite(
    missing.map((b) => ({
      updateOne: {
        filter: { matchId, seq: b.seq, commentary: null },
        update: { $set: { commentary: templateCommentary(b) } },
      },
    }))
  );
  return result.modifiedCount;
}
