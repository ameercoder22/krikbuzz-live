# Architecture

How the parts that must not go wrong work, and why. Paths are under `server/src/`.

## One ball, start to finish

`executeBallTransaction` in `services/simulator.ts` does this for each ball:

1. Take the in-process lock for the match.
2. Start a MongoDB transaction and check that this process still holds the simulator lease.
3. Pick a delivery and apply it with the pure function `applyDelivery` in `services/scoring.ts`.
4. Insert the ball, update the match (only if its `seq` has not changed), and score or void predictions.
5. Commit.
6. Only now broadcast the ball and the new score. After an over, broadcast the leaderboard too.
7. Hand the ball to the commentary queue, which returns at once.

Because step 4 is one transaction, the score, the ball list and prediction points cannot disagree.
Because broadcasting comes after the commit, fans never see a ball that was later rolled back.

If the commit result is unknown (for example the network drops at that moment), the server looks the
ball up by `seq` before deciding. If it was saved but not sent, it is sent before the next ball.
On startup the match document is repaired from the stored balls if it is behind. `seq` is never reused.

## Lease and fencing: only one simulator

During a deploy, Render can run the old and new process together for a moment. Both must not bowl.

- The bowler must hold a row in `simulatorleases`. It lasts 15 seconds and is renewed every 5.
- Each takeover increases a **fencing token**.
- Every ball's transaction checks the owner, token and expiry. A process that paused and woke up late
  has an old token, so its write is refused.
- A process whose renewal is refused closes its sockets, so its fans reconnect with their last `seq`.

## Replay to live

`services/realtime/hub.ts`. A client is `REPLAYING`, then `LIVE`.

```mermaid
sequenceDiagram
  participant C as Client (last seq 100)
  participant H as Hub
  participant D as MongoDB
  C->>H: /ws?matchId=demo&since=100
  H->>H: join room as REPLAYING
  H->>D: balls after 100
  Note over H: ball 104 is bowled, kept in this client's buffer
  D-->>H: 101, 102, 103
  H-->>C: 101, 102, 103
  H-->>C: 104 from the buffer
  H-->>C: live
```

- Within one process, joining before reading means no ball can fall between history and live. During a
  deploy, two processes overlap and do not share broadcasts; a fan there catches up on the next reconnect.
- If the database read already included ball 104, the buffered copy is skipped by `seq`.
- Replay is read in batches of 50 and checked for gaps.
- Limits protect the server: a 30 second replay timeout, 500 buffered messages, and slow live clients
  with more than 1 MB waiting are disconnected so they can reconnect and catch up.
- A ping every 25 seconds removes dead connections.

## Retention and resync

The match never ends, so old balls must go or the free database fills up. Once a minute, balls from
**finished** cycles older than `BALL_RETENTION_HOURS` are deleted, and `oldestRetainedSeq` is updated in the
same transaction. The current cycle is never deleted.

A client asking for something older gets a `resync` with a full score snapshot, then every ball still
stored. The REST route says the same with `truncated: true`. Missing data is always announced, never hidden.

## Predictions under concurrency

Saving a prediction and bowling a ball use the same match lock. So a prediction is either saved before
the over's first ball, or it sees that ball and is refused with 409. The lock is per process, so during
the short overlap of a deploy a late prediction is possible.
Two identical requests racing are stopped by the unique index: one succeeds, the other gets 409.

## AI never blocks the match

`services/ai/commentary.ts` holds a small queue in memory.

- `enqueue` returns immediately. Balls waiting for the next Gemini call share it.
- At most 6 balls wait; beyond that the oldest gets a template line.
- A line is saved only if the ball has none, so one ball is never announced twice.
- On shutdown, waiting balls get templates. On startup, stored balls without a line get one.
- After a 429 the model is left alone for 15 seconds. An unknown model name (404) falls back to the default.

`services/ai/askMatch.ts` separates understanding from answering. Gemini returns only
`{ intent, player }` from fixed lists. `buildAnswer` then computes the reply from the match and its
balls. Even a fully hijacked model could only pick the wrong question, not make up a figure.

## What depends on a single process

The match lock, chat and question rate limits, the commentary queue and WebSocket rooms are all in
memory. That is right for one free instance and simple to reason about. The README lists what would
move to Redis or a separate worker first.
