import { describe, expect, it } from 'vitest';
import type { IMatch } from '../../src/models/Match.js';
import {
  applyDelivery,
  createFreshCycleState,
  type DeliveryInput,
  type MatchSnapshot,
} from '../../src/services/scoring.js';
import {
  buildAnswer,
  findPlayers,
  INTENTS,
  matchKeywords,
  REFUSAL,
  type AskChoice,
} from '../../src/services/ai/askMatch.js';

const run = (batterRuns: number): DeliveryInput => ({
  batterRuns, extraRuns: 0, extraType: 'none', wicket: false, wicketKind: null,
});
const extra = (extraType: 'wide' | 'noball' | 'legbye', batterRuns = 0): DeliveryInput => ({
  batterRuns, extraRuns: 1, extraType, wicket: false, wicketKind: null,
});
const OUT: DeliveryInput = { ...run(0), wicket: true, wicketKind: 'bowled' };

/** Plays deliveries through the real scoring engine, so answers are checked against real state. */
function play(deliveries: DeliveryInput[], maxOvers = 5) {
  let state: MatchSnapshot = createFreshCycleState(
    { _id: 'demo', title: 't', teamA: 'India', teamB: 'Australia', seq: 0, oldestRetainedSeq: 1 },
    1
  );
  const balls = [];
  for (const d of deliveries) {
    const applied = applyDelivery(state, d, maxOvers);
    balls.push(applied.ballRecord);
    state = applied.nextState;
  }
  const match = state as unknown as IMatch;
  const answer = (intent: AskChoice['intent'], player: string | null = null) =>
    buildAnswer({ intent, player }, match, balls, maxOvers);
  return { match, answer };
}

// Over 1 (Starc): 4 wide 1 6 out 0 legbye = 13 runs, 1 wicket. Then 2 off the first ball of over 2.
const FIRST_INNINGS = [run(4), extra('wide'), run(1), run(6), OUT, run(0), extra('legbye'), run(2)];

describe('answers are computed from match data', () => {
  it('covers every intent in the first innings', () => {
    const { match, answer } = play(FIRST_INNINGS);
    expect(match.innings1).toMatchObject({ runs: 15, wickets: 1, legalBalls: 7 });
    expect(answer('score')).toBe('India are 15/1 after 1.1 overs in the first innings.');
    expect(answer('wickets')).toBe('India have lost 1 wicket.');
    expect(answer('run_rate')).toBe('India are scoring at 12.86 runs per over.');
    expect(answer('target')).toBe('There is no target yet. India are still batting first and are 15/1.');
    expect(answer('last_over')).toBe(
      'The last completed over (innings 1, over 1, M. Starc) went for 13 runs and 1 wicket.'
    );
    expect(answer('boundaries')).toBe('This match has seen 1 four and 1 six so far.');
    expect(answer('boundaries', 'S. Gill')).toBe('S. Gill has hit 0 fours and 1 six.');
    expect(answer('at_the_crease')).toBe(
      `${match.striker} is on strike with ${match.nonStriker} at the other end, and J. Hazlewood is bowling.`
    );
    expect(answer('unsupported')).toBe(REFUSAL);
  });

  it("matches the scoring engine's own batter and bowler figures", () => {
    const { match, answer } = play(FIRST_INNINGS);
    for (const b of match.batterStats.filter((s) => s.balls > 0)) {
      const reply = answer('batter_runs', b.name);
      expect(reply).toContain(b.out ? 'was out for' : 'has scored');
      expect(reply).toMatch(new RegExp(` ${b.runs} runs? off ${b.balls} balls?\\.$`));
    }
    const starc = match.bowlerStats.find((s) => s.name === 'M. Starc')!;
    expect(starc).toMatchObject({ runsConceded: 12, wickets: 1, legalBalls: 6 });
    expect(answer('bowler_figures', 'M. Starc')).toBe('M. Starc has 1 wicket for 12 runs in 1.0 overs.');
    expect(answer('bowler_figures')).toContain('M. Starc has the best figures');
  });

  it('reports one top scorer, or joint top scorers', () => {
    expect(play([run(4), run(1), run(6)]).answer('top_scorer')).toBe(
      'S. Gill is the top scorer with 6 runs off 1 ball.'
    );
    expect(play([run(1), run(1)]).answer('top_scorer')).toBe(
      'R. Sharma and S. Gill are the joint top scorers with 1 run each.'
    );
  });

  it('covers both teams during a chase', () => {
    const { answer } = play([...Array(6).fill(run(2)), run(4)], 1);
    expect(answer('score')).toBe('Australia are 4/0 after 0.1 overs, chasing 13. India made 12/0.');
    expect(answer('target')).toBe(
      'Australia need 9 more runs from 5 balls to reach the target of 13. They are 4/0 after 0.1 overs.'
    );
    expect(answer('last_over')).toContain('innings 1, over 1');
    expect(answer('wickets')).toBe('Australia have lost 0 wickets. India lost 0 in the first innings.');
    expect(answer('run_rate')).toBe('Australia are scoring at 24 runs per over. India finished at 12.');
  });

  it('says so when nothing has happened yet, and never invents a number', () => {
    const { answer } = play([]);
    expect(answer('top_scorer')).toBe('No batter has scored a run in this match yet.');
    expect(answer('last_over')).toBe('No over has been completed in this match yet.');
    expect(answer('bowler_figures')).toBe('Nobody has bowled in this match yet.');
    expect(answer('batter_runs', 'V. Kohli')).toBe('V. Kohli has not faced a ball in this match yet.');
    expect(answer('bowler_figures', 'A. Zampa')).toBe('A. Zampa has not bowled in this match yet.');
    expect(answer('batter_runs')).toBe(REFUSAL);
    for (const intent of INTENTS) expect(answer(intent)).not.toMatch(/NaN|undefined|null/);
  });
});

describe('keyword fallback', () => {
  it.each<[string, AskChoice['intent'], string | null]>([
    ["What's the score?", 'score', null],
    ['How many wickets have fallen?', 'wickets', null],
    ['What is the current run rate?', 'run_rate', null],
    ['Who is the top scorer?', 'top_scorer', null],
    ['Who has scored the most runs?', 'top_scorer', null],
    ['How many runs has Kohli scored?', 'batter_runs', 'V. Kohli'],
    ['How many wickets does Bumrah have?', 'bowler_figures', 'J. Bumrah'],
    ['How many sixes so far?', 'boundaries', null],
    ['What happened in the last over?', 'last_over', null],
    ['How many runs do they need?', 'target', null],
    ['Who is batting?', 'at_the_crease', null],
    ['How many runs did Kuldeep Yadav make?', 'batter_runs', 'K. Yadav'],
    ['How many runs did Yadav make?', 'unsupported', null],
    ['Do you like pizza?', 'unsupported', null],
    // A word it does not know may be a player or a limit it cannot apply, so it refuses.
    ['How many runs has Dhoni scored?', 'unsupported', null],
    ['dhoni runs', 'unsupported', null],
    ['What was the score after over 2?', 'unsupported', null],
    ['How many runs came in the first over?', 'unsupported', null],
    ['How many runs did Kohli make in over 2?', 'unsupported', null],
    ["Show Yadav's runs", 'unsupported', null],
    ["Who's Yadav and how many runs has he made?", 'unsupported', null],
    ["What is Virat Kohli's score?", 'batter_runs', 'V. Kohli'],
    ['kitne sixes lage?', 'boundaries', null],
    ["What is India's score right now?", 'score', null],
    ['How many 4s and 6s so far?', 'boundaries', null],
  ])('%s -> %s', (question, intent, player) => {
    expect(matchKeywords(question)).toEqual({ intent, player });
  });

  it('tells apart players who share a surname', () => {
    expect(findPlayers('S. Yadav runs')).toEqual(['S. Yadav']);
    expect(findPlayers('Yadav runs')).toEqual(['S. Yadav', 'K. Yadav']);
  });
});
