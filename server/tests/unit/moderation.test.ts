import { describe, expect, it } from 'vitest';
import { isBlockedLocally } from '../../src/services/moderation.js';
import { SlidingWindowLimiter } from '../../src/services/rateLimit.js';

describe('local chat blocklist', () => {
  it.each([
    'fuck you',
    'FUUUCK this',
    'f u c k you',
    'f.u.c.k off',
    'you are a b1tch',
    'what an @sshole',
    'you are such a stupid loser',
    "You're pathetic",
    'you idiot',
    'kill yourself',
    'I will kill you',
    'tu chutiya hai',
    'f\u200buck off',
  ])('blocks %j', (text) => {
    expect(isBlockedLocally(text)).toBe(true);
  });

  it.each([
    'What a six by Rohit!',
    'That was a terrible shot',
    'India is getting smashed 150/4',
    'Bumrah is killing it today',
    'Classic assessment of the pitch, Scunthorpe style',
    'Did you see that stupid run out?',
    'you are right, great ball',
    'क्या शॉट है!',
    'a b c of batting',
  ])('allows %j', (text) => {
    expect(isBlockedLocally(text)).toBe(false);
  });
});

describe('SlidingWindowLimiter', () => {
  it('allows 5 hits per 10 s, reports the wait, and frees a slot as the oldest hit expires', () => {
    const limiter = new SlidingWindowLimiter(5, 10_000);
    for (let i = 0; i < 5; i++) expect(limiter.take('a', 1000 + i * 100)).toBe(0);
    expect(limiter.take('a', 2000)).toBe(9000);
    expect(limiter.take('b', 2000)).toBe(0);
    expect(limiter.take('a', 10_999)).toBe(1);
    expect(limiter.take('a', 11_000)).toBe(0);
    expect(limiter.take('a', 11_000)).toBe(100);
  });
});
