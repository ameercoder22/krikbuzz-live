# Krikbuzz Live

A mobile-first, real-time cricket match centre with ordered WebSocket replay-to-live, atomic match state & ball persistence, predictions, fan chat, and grounded AI commentary/Q&A.

## Setup

1. Copy `.env.example` to `.env` and fill in `MONGO_URI`, `JWT_SECRET`, and `ADMIN_*` credentials.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run typecheck and tests:
   ```bash
   npm run typecheck
   npm test
   ```
4. Start in development:
   ```bash
   npm run dev
   ```
5. Run the standalone WebSocket replay/live smoke test against the running server:
   ```bash
   node scripts/test-websocket.mjs
   ```

## Environment Variables

See `.env.example` for all supported variables:
- `PORT` (default `3000`)
- `MONGO_URI` (MongoDB replica set / Atlas URI required for multi-document transactions)
- `JWT_SECRET`, `JWT_EXPIRES_IN`
- `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`
- `BALL_INTERVAL_MS` (default `2500`)
- `INNINGS_MAX_OVERS` (default `5`)
- `BALL_RETENTION_HOURS` (default `1`; completed cycles older than this are pruned while active-cycle balls are always retained)

## Architecture & Limits

- **Single-Instance Requirement:** The in-process per-match mutex (`withMatchLock`) serializes ball generation, prediction checks, reconciliation, and retention pruning. This design relies on running **a single server instance** (with one simulator loop).
- **Atomic Sequencing:** Every delivery inserts a `Ball`, updates `Match`, and scores/voids `Prediction`s inside a single MongoDB transaction. Startup and post-failure reconciliation (`reconcileMatchState` / `reconcileInsideLock`) repairs `Match` if it ever falls behind active-cycle `Ball`s without ever lowering or reusing `seq`.
- **Ordered Replay-to-Live (`/ws?matchId=<id>&since=<seq>`):** Sockets register in `REPLAYING` state before querying MongoDB, receive `resync` if `since < oldestRetainedSeq - 1` or `since > match.seq`, replay retained balls in batches, flush buffered live events (`ball`, `score`, coalesced `leaderboard`, `commentary`, `chat`) without duplicates, and transition to `LIVE`.
- **Known Limitation:** Innings and cycle transitions are instant. If an innings ends early (all out or target chased), the prediction window for `innings 2, over 1` (or `cycle + 1, over 1`) never opens for that transition.
