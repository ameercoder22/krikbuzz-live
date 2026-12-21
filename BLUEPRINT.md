# Krikbuzz Live: Blueprint

BRIEF.md holds the requirements and wins over this file.

## 1. Priorities
1. Exact API contract. 2. Reliable WebSocket delivery and replay. 3. Correct scoring.
4. Predictions, chat, AI. 5. Tests and deployment. 6. UI polish. 7. Bonus, only when all above pass live.

## 2. Stack
- TypeScript. React + Vite + Tailwind. Node + Express + Zod. JWT + bcrypt.
- MongoDB Atlas + Mongoose. Native `ws`. Gemini API. Vitest + Supertest.
- **One deployed service, one URL:** Express serves the API, `/ws` and the built React app.
- Host must support WebSockets and must not sleep when idle. Run exactly one instance (one simulator).

## 3. Data
Collections: users, matches, balls, predictions, chatMessages.
- Ball: matchId, seq, cycle, innings, over, ballInOver, batter, bowler, batterRuns, extraRuns, extraType, wicket, legal, timestamp, commentary.
- `seq` counter and `cycle` live in the match document. Neither ever resets, including on restart.
- Unique indexes: users.email; balls (matchId, seq); predictions (userId, matchId, cycle, innings, over).
- The server assigns `cycle`; the request body stays `{innings, over, bucket}`.
- Retention: delete balls from old completed cycles (configurable, default 24 hours). Never delete the active cycle. Check Atlas storage after a few hours of running.

## 4. Scoring rules
- Wides and no-balls add runs but are not legal balls. Byes and leg-byes are team runs, not batter runs.
- Run rate = total runs × 6 / legal balls (0 when no legal balls).
- Over numbers start at 1.
- Prediction buckets count all runs in the over, including extras. Exact = 10, adjacent = 3, otherwise 0.
- An over cut short (all out) is scored on the runs made.
- Cap innings length (configurable) so a full cycle is quick to demo.

## 5. Simulator
- One ball every 2.5 s (safely inside the 3 s limit).
- On restart, resume from stored match state.
- `POST /simulate` (admin) triggers the next ball through the same code path as the timer.
- Admin account is seeded from environment variables. Signup always creates a fan.

## 6. Realtime
- Order for each ball: save, update match state, broadcast.
- On connect: register the socket, buffer live balls, replay `seq > since` from the database, flush the buffer without duplicates, then go live.
- The client reconnects with backoff and ignores any `seq` already processed.
- Commentary is sent later as `"type": "commentary"` with the ball's `seq`, never as a second `ball`. Replayed balls include stored commentary.
- If `since` is older than retained history, send `"type": "resync"` with a score snapshot.
- Heartbeat to drop dead sockets; close very slow ones.

## 7. AI
- **Commentary:** asynchronous, one job per ball, saved. Call Gemini only while at least one fan is connected, up to a configurable daily cap; otherwise use a template.
- **Ask the match:** the model only picks from a fixed list of queries (top scorer, score, wickets, run rate, batter runs, boundaries, last over). Code computes the numbers for the current cycle. The answer is built from those numbers; unknown questions are refused.
- **Moderation:** small local blocklist first, then Gemini with validated JSON output. Abuse returns 422. If moderation is unavailable, reject with 503 and do not broadcast.
- Rate limit chat before calling the model. Rate limit Ask the match too.
- Keep separate daily budgets so commentary cannot starve moderation and Q&A.
- Keys stay in environment variables on the server.

## 8. UI
Mobile-first: live indicator, scorecard, current over, ball feed with commentary, predictions, leaderboard, chat, Ask the match. Deep navy, green live accents. Loading, empty, error and reconnecting states. Labelled controls, keyboard support, good contrast.

## 9. Schedule
| Date | Target |
|---|---|
| 21–22 Dec | Setup, models, auth, health, matches, simulator, `/ws`, first deploy |
| 23 Dec | Replay, balls API, scoreboard, 50-client test on the live link |
| 24 Dec | Predictions, leaderboard, chat, moderation |
| 25 Dec | Commentary, Ask the match, UI states |
| 26 Dec | Tests, README, final checks, submit |

## 10. Working rules
- One feature at a time: plan, implement, test, review (CodeRabbit), commit, push.
- Nothing is "done" until tested. Redeploy after each milestone.
- After each milestone, explain the code and quiz me before moving on.
- Keep AI_NOTES.md: what AI wrote, what was checked or fixed, what broke.

## 11. Tests and done criteria
- Contract tests for every route; unit tests for scoring and prediction points.
- Replay test: disconnect, miss balls, reconnect, no gaps or duplicates.
- Load test: 50 clients on the live URL, every ball within 1 s.
- Duplicate and late predictions rejected; 6th chat message in 10 s returns 429.
- README with setup, environment variables, architecture and limits.
- No secrets in the repo.

## 12. Scaling to 100,000 fans (explain, don't claim)
First limits: one Node process's connections and fan-out, then database load from reconnect storms and LLM quota.
Fix: several WebSocket instances behind a load balancer, one simulator publishing through Redis, cached recent balls and snapshots, backpressure.
