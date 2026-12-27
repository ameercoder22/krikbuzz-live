# AI Notes

Log of AI-assisted work, verification, and issues caught/fixed.

## Milestone 1: Setup, Env, Models, Health, Auth, Matches
- **Written:** Express + TypeScript workspace setup, Zod env validation (`BALL_RETENTION_HOURS` default `1`), Mongoose schemas (`User`, `Match`, `Ball`, `Prediction`, `ChatMessage`) with unique/query indexes, JWT + `bcryptjs` auth (`signup` forced to `fan`, admin seeded from env), `GET /api/health`, `GET /api/matches`, and 6 contract tests.
- **Verified:** `npm run typecheck` and `vitest` contract suite (6/6 passing).
- **Broke & Fixed:**
  1. `mongodb-memory-server` failed in sandbox due to `EPERM` on the external `E:\dev-cache\mongoms` cache and an incomplete 7.0.24 download; resolved by using the cached `8.2.6` binary (`MONGOMS_VERSION=8.2.6`).
  2. Test-only admin route mounted after `createApp()` hit the `/api` 404 catch-all; fixed by adding an optional `configureRoutes` hook in `createApp()` before the 404 handler.

## Milestone 2: Scoring Engine, Simulator, Transactions, Reconcile, Retention, WS Replay
- **Written:**
  - Pure cricket scoring engine (`server/src/services/scoring.ts`) handling legal/illegal balls, extras, run rate, over/innings/cycle transitions, and prediction bucket scoring.
  - Per-match async mutex (`server/src/services/lock.ts`), transactional simulator + atomic prediction scoring/voiding + startup/post-failure reconciliation (`reconcileMatchState` / `reconcileInsideLock`) + active-cycle-safe retention pruning (`server/src/services/simulator.ts`).
  - `GET /api/matches/:id/balls` (with `truncated: true` and `oldestRetainedSeq` when `since < oldestRetainedSeq - 1`) and admin-only `POST /api/matches/:id/simulate` (`server/src/routes/matches.ts`).
  - Native `ws` `MatchHub` (`server/src/services/realtime/hub.ts`) with batched replay, 30s replay timeout, live-only slow-socket cutoff, `resync` on pruned/ahead `since` or buffer overflow, and ordered buffer flush (`ball`, `score` + fresh snapshot, coalesced `leaderboard`, mid-replay `commentary`, `chat`).
  - Unit tests (`server/tests/unit/scoring.test.ts`) covering extras, run rate, over rollover, all out mid-over, target chase, innings cap, and cycle rollover; plus `MongoMemoryReplSet` integration tests (`server/tests/contract/milestone2.test.ts`) covering transactions, unlocked parallel `executeBallTransaction` rejection, `INNINGS_MAX_OVERS=1` multi-cycle pruning, heartbeat dead-socket cleanup, and `LIVE`-only slow-socket cutoff.
- **Verified:** `npm run typecheck` and full `vitest` suite (all unit + Milestone 1 + Milestone 2 tests passing with `MongoMemoryReplSet`).
- **Broke & Fixed:**
  - `ballInOver` previously counted all deliveries in the over (reaching `.7`, `.8` on wides/no-balls). Changed `ballInOver` to `legalBallsInOver + 1` in `scoring.ts` and removed the `deliveriesInOver` count query from `simulator.ts`, keeping `Ball.exists(...)` for prediction lock checks.
  - Replaced `setInterval` in `startDemoSimulator` with recursive `setTimeout` + `NODE_ENV === 'test'` / `VITEST` guard so ticks cannot overlap and the simulator never auto-starts under Vitest.

## PR #1 Review Fixes & Dependency Security Audit
- **Accepted Dev-Only Audit Findings (deferred):** `vitest` (`2.1.9`), `tinypool`, `vite`, `vite-node`, `@vitest/mocker`, `esbuild`, `mongodb-memory-server`, and `mongodb-memory-server-core` are dev/test-only dependencies not bundled or executed in the production server runtime (`npm audit --omit=dev` excludes them). Fixing them requires breaking major upgrades (`vitest@5.x`, `mongodb-memory-server@12.x`), so they are accepted for now and tracked for a dedicated tooling upgrade.
- **Production Audit Findings (tracked):** `mongoose@8.x` / transitive `mongodb@6.x` and `zod@3.x` require breaking major upgrades (`mongoose@9.x`, `zod@4.x`) to clear `npm audit --omit=dev`; not force-upgraded to avoid breaking schema/validation APIs before Milestone 3.
  - Spreading a Mongoose subdocument (`{ ...m.innings1 }`) in `cloneSnapshot` copied Mongoose internal properties instead of plain numeric fields, causing `innings1.runs`/`wickets` to become `undefined`/`NaN`. Fixed by explicitly copying plain fields in `cloneSnapshot`.
  - Ensured `reconcileInsideLock` never re-acquires `withMatchLock` so post-failure recovery inside the simulator lock cannot deadlock.
  - Used `MongoMemoryReplSet` instead of standalone `MongoMemoryServer` so multi-document MongoDB transactions run in tests.

## CodeRabbit round 1 (predictions): reviewed and deferred
- **Older leaderboard HTTP request can overwrite a newer one:** Deferred because the current guard already protects against newer WebSocket leaderboard updates, and concurrent REST refreshes are rare with low blast radius during normal play.
- **Older prediction fetch can replace newer state:** Deferred because prediction fetches are short single-user reads that converge on the next refresh, and adding request-sequence bookkeeping was kept out of this minimal fix.
- **Stale response after sign-out and sign-in:** Deferred because switching accounts resets the user/token dependencies and aborts the main effect; a broader epoch guard is unnecessary for the current milestone scope.
- **`cycle` is not sent with a prediction:** Deferred intentionally to match the brief's API contract (`{ innings, over, bucket }`), where the server always owns and assigns `cycle` to prevent spoofing.

## Load test, chat and AI features
- **AI wrote:** the load-test script, chat routes and panel, moderation, the Gemini client, commentary queue, "Ask the match", their tests, and these docs.
- **How it was checked:** typecheck, build and all tests before each merge (193 server and 85 client tests at the end), browser checks on desktop and mobile sizes, and trial runs against the real Gemini API. Tests themselves never call Gemini.
- **What broke and was fixed:**
  1. `gemini-2.5-flash-lite` returned 404 for a new API key. The default is now `gemini-3.5-flash-lite`, and an unknown model falls back to it.
  2. One AI call per ball hit the free limit of 15 calls a minute. Waiting balls now share a call, and commentary uses a separate model so it cannot slow down chat or questions.
  3. The real model wrote "caught behind" when the data only said "caught". The prompt was tightened and the line check now rejects field positions.
  4. The live site then showed "into the covers", also not in the data. A failing test was added and the check widened.
  5. In the live contract check, Gemini timed out and a subtle insult was accepted. Moderation now asks a second model before relying on the blocklist. The next live check blocked it.
  6. Gemini sometimes returned 503. Templates, keyword matching and the local blocklist cover it.
  7. Two timing tests were flaky when several test databases ran together. Server test files now run one at a time.
  8. A new test copied a Mongoose document with `...` and lost its fields, the same mistake as in Milestone 2. Fixed with `.toObject()`.
- **Decisions that differ from the first plan:**
  - Commentary is batched instead of one job per ball, because of the free limit.
  - If both AI moderation models are unavailable, the blocklist decides alone, instead of refusing all messages with 503.
  - A small "ball committed" hook was added to `simulator.ts`. Scoring and transactions were not changed.
- **CodeRabbit:** PRs #4 to #8 were merged before its review finished, which cancelled it. The chat and AI code (#5 to #8) was then reviewed through a separate review-only PR, #10. It found no Critical or Major issues. Findings about the docs were corrected; these Minor ones are deferred:
  - *Commentary queue:* a failed save can skip the rest of its batch until the next restart fills it in; balls recovered after an unclear commit, or bowled during a deploy or shutdown, may get no live line.
  - *Rare timing:* the score in a commentary line, or an answer that spans a match rollover, could use a newer snapshot.
  - *Chat:* the index does not include `_id`, and the list may not follow new messages after 200 live ones.
  - *Ask panel:* text typed while waiting for an answer is cleared.
  - *Tests:* three tests depend on environment values or assert inside a mock.
  - *Lease:* sockets may stay open if a renewal errors after the lease has already expired.
- **Load test failures traced:** runs from the laptop began to fail. Running the same test from GitHub Actions at the same moment passed, which showed the laptop's connection was at fault. Details are in docs/LOAD_TEST.md.
- **Fixed afterwards, from the same review (tests written first):** commentary can no longer say "bowled" without a wicket, claim zero runs or a dot ball when runs were scored, name "long on" or "mid off", or call a single a boundary. Without Gemini, Ask refuses any question containing a word it does not know, so "Dhoni" or "over 2" no longer gets the team score.
- **Deferred:** the pause during a deploy (the old process does not release its lease); rate limits for login and sign-up; Redis for a second instance; wicket and innings summaries.
