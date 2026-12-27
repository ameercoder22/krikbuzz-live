# Krikbuzz Live

A mobile-first, real-time cricket match centre. A simulated India vs Australia match runs all day,
every ball reaches every fan over a WebSocket, and a fan who loses network gets the missed balls back
in order. Fans can predict overs, chat, and ask questions that are answered only from stored data.

**Live:** https://krikbuzz-live-3o4z.onrender.com (Render Free: the first visit after a quiet spell can take about a minute to wake)

More detail: [Architecture](ARCHITECTURE.md) · [Load test](docs/LOAD_TEST.md) · [Walkthrough and Q&A](docs/WALKTHROUGH.md) · [AI usage log](AI_NOTES.md) · [Brief](BRIEF.md)

## What is built

| Requirement | How it works here | Main files |
|---|---|---|
| **M1** Auth and roles | bcrypt passwords, JWT bearer tokens. Sign-up always creates a fan; the admin is seeded from env. The role is re-checked in the database on each request | `routes/auth.ts`, `middleware/auth.ts` |
| **M2** Live feed | Ball, score and prediction results are saved in one MongoDB transaction. Only legal balls count towards overs | `services/scoring.ts`, `services/simulator.ts` |
| **M3** Realtime | One WebSocket hub per process. Reconnect with `since=<seq>` replays missed balls before live ones | `services/realtime/hub.ts` |
| **M4** Predictions | One pick per fan per over, locked by the first ball, scored in the same transaction as the last ball | `routes/matches.ts`, `services/scoring.ts` |
| **M5** Fan chat | Realtime, 5 messages per 10 seconds, blocklist plus Gemini moderation (422) | `routes/chat.ts`, `services/moderation.ts` |
| **M6** AI | A commentary line per ball, checked against that ball. "Ask the match" computes every number in code | `services/ai/` |
| **M7** Product quality | Responsive layout, loading, empty and error states, labelled controls and keyboard use | `client/src/` |

Server paths are under `server/src/`.

### Feature status

| Feature | Status |
|---|---|
| M1 to M7 (mandatory) | Built and live |
| G1: WebSocket hub on 2 instances with Redis | Not built; the plan is in [Scaling](#scaling-to-100000-fans-not-built) |
| G2: AI innings summary | Not built |
| Bonus: wicket push notifications, offline PWA, voice Ask | Not built |

## Test logins

- **Fan:** sign up on the live site with any name and email, and a password of at least 6 characters. No email is sent, so a made-up address works.
- **Without an account:** the score, commentary, leaderboard, chat reading and "Ask the match" are open to everyone.
- **Admin:** the login is not published, because this repository is public. Reviewers can ask the owner for it.
  To try admin rights locally, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`; that account is created on start.

## AI usage

AI coding assistants helped write the code, tests and documents. [AI_NOTES.md](AI_NOTES.md) is the log:
what was written, how it was checked, and what broke and was fixed.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React client]
  end
  subgraph Render["One Render instance (Node)"]
    API[Express REST API]
    HUB[WebSocket hub]
    SIM[Ball simulator]
    COM[Commentary queue]
  end
  DB[(MongoDB Atlas)]
  AI[Gemini API]

  UI -- REST --> API
  UI <-- "/ws?matchId&since" --> HUB
  SIM -- "one transaction per ball" --> DB
  SIM -- "after commit" --> HUB
  SIM -. "after broadcast, not awaited" .-> COM
  COM -- commentary line --> DB
  COM --> HUB
  API --> DB
  API -- "chat message" --> HUB
  HUB -- "replay missed balls" --> DB
  COM --> AI
  API -- "moderation, question intent" --> AI
```

One service serves the API, the WebSocket and the built React app, so there is one URL to deploy and check.

**Stack:** TypeScript, Express, `ws`, Mongoose and MongoDB Atlas, Zod, React 18, Vite, Tailwind, Vitest.

## API

Errors look like `{ "error": "..." }`. Protected routes need `Authorization: Bearer <token>`.

| Route | Access | Result |
|---|---|---|
| `GET /api/health` | public | `{ "status": "ok" }`, does not touch the database |
| `POST /api/auth/signup` `{email,password,name}` | public | 201 `{ token, user }`; 409 if the email is taken |
| `POST /api/auth/login` `{email,password}` | public | `{ token, user }`; 401 if wrong |
| `GET /api/matches` | public | `{ matches }` with score, scorecard, latest `seq` and the open prediction |
| `GET /api/matches/:id/balls?since=<seq>` | public | `{ balls }` after `seq`; adds `truncated: true` if older balls were pruned |
| `POST /api/matches/:id/predictions` `{innings,over,bucket}` | signed in | 201 `{ prediction }`; 409 if locked or already made |
| `GET /api/matches/:id/predictions` | signed in | the caller's own predictions |
| `GET /api/matches/:id/leaderboard` | public | `{ entries }`, top 50 |
| `GET /api/matches/:id/chat` | public | `{ messages }`, latest 50, oldest first |
| `POST /api/matches/:id/chat` `{text}` | signed in | 201 `{ message }`; 422 blocked; 429 too fast, with `Retry-After` |
| `POST /api/matches/:id/ask` `{question}` | public | `{ "answer": "..." }`; 10 questions a minute |
| `POST /api/matches/:id/simulate` | admin | bowls one ball now; 403 for a fan. Send an `Idempotency-Key` header so a retry does not bowl twice |

```bash
curl -X POST https://krikbuzz-live-3o4z.onrender.com/api/matches/demo/ask \
  -H "Content-Type: application/json" -d '{"question":"What is the score?"}'
```

### WebSocket

Connect to `/ws?matchId=demo&since=<last seq you have>`. Every message is JSON.

| `type` | Meaning |
|---|---|
| `ball` | One delivery, with an increasing integer `seq` |
| `live` | Replay is finished; everything after this is live |
| `score` | Score snapshot after a ball |
| `commentary` | The line for an earlier ball, matched by `seq` |
| `chat`, `leaderboard` | A new chat message, or fresh standings after an over |
| `resync` | Some requested balls no longer exist, or `since` is ahead of the server; includes a fresh snapshot |

```json
{ "type": "ball", "matchId": "demo", "seq": 38048, "innings": 1, "over": 3, "ballInOver": 2,
  "batter": "V. Kohli", "bowler": "J. Hazlewood", "batterRuns": 4, "extraRuns": 0, "extraType": "none",
  "wicket": false, "wicketKind": null, "legal": true, "commentary": null }
```

(The example shows the main fields; the values are illustrative.)

## How a reconnecting fan gets missed balls

1. The client remembers the last `seq` it received and reconnects with `since=<seq>`.
2. The server adds the socket to the room as `REPLAYING` **before** it reads the database.
3. It sends the stored balls after `seq`, in order. Balls bowled meanwhile wait in that client's buffer.
4. It sends the buffered messages, skipping any ball already sent, then `live`.

Registering first closes the gap where a ball could land between "read history" and "join live".
`seq` makes duplicates easy to spot. Balls of the current match cycle are always kept; balls of finished
cycles are kept for an hour after they were bowled. If a requested ball is gone, the client gets a
`resync` and the balls still stored.

## Predictions

- Open for the next over (or the current over, until its first ball). A wide counts as the first ball.
- Buckets are `0-5`, `6-10` and `11+` total runs, extras included.
- Exact bucket 10 points, neighbouring bucket 3, otherwise 0.
- A unique database index allows one prediction per fan per over, even if two requests race.
- If an innings ends early, predictions for overs never bowled are void and do not count.

## AI design and guardrails

The rule is simple: **the model chooses words or categories; stored data decides every number.**

**Commentary.** The ball is saved and broadcast first, so AI can never delay it. Waiting balls are
sent to Gemini together, at most one call every 7.5 seconds, because the free tier allowed 15 calls a
minute and the match bowls about 21 balls a minute. Each line is then checked in code: the right
players, no number that does not belong to that ball, and none of the common claims the data cannot
prove (such as "caught behind" or "back-to-back boundaries"). A line that fails,
or any API error, is replaced by a template built from the ball. When nobody is connected, templates
are used and no AI call is made.

**Ask the match.** The model only maps the question to a fixed intent and, if needed, a listed player.
Code reads the current match's balls, computes the figure and writes the sentence. Questions the data cannot answer
are refused. If Gemini is down, keyword matching picks the intent and refuses any question with a word it does not know.

**Moderation.** A local blocklist runs first, then Gemini. If that call fails, a second model is asked.
If both fail or the daily cap is used, the blocklist alone decides, so chat keeps working but subtle abuse may get through. This is a deliberate choice.

**Limits.** Every call has a 3 second timeout and a validated JSON reply. Daily caps are counted in
MongoDB per purpose, so commentary cannot use up the moderation or question budget.

## Data model

| Collection | Holds | Key index |
|---|---|---|
| `users` | Email, bcrypt hash, role, token version | unique `email` |
| `matches` | Current score, scorecard, latest `seq` | `_id` (`demo`) |
| `balls` | Every retained delivery | unique `(matchId, seq)` |
| `predictions` | Pick, points, void flag | unique per user, match, cycle, innings and over |
| `chatmessages` | Accepted messages only | `(matchId, createdAt)` |
| `simulatorleases` | Which process may bowl | `_id` (match) |
| `simulationrequests` | Receipts so a retried admin ball is not bowled twice | unique `(matchId, requestId)` |
| `aiusages` | Daily AI call counters | removed automatically after 3 days |

## Security

- Passwords are hashed with bcrypt; the API never returns the hash.
- Admin rights need both an admin token and an admin role in the database. Changing the token version ends old tokens.
- Request bodies are validated on the server, and JSON bodies over 100 KB are rejected.
- Production refuses to start with a missing, short or placeholder JWT secret or admin password.
- Secrets live only in environment variables; `.env` is ignored by Git.
- User text goes to Gemini as data, and the output must fit a fixed schema.

## Run locally

Needs a recent Node.js (built and tested with 24) and a MongoDB **replica set** (Atlas works), because the app uses transactions.

```bash
npm install
cp .env.example .env     # then fill in MONGO_URI, JWT_SECRET and ADMIN_*
npm run build
npm start                # http://localhost:3000
```

For development, run `npm run dev` (server) and `npm run dev:client` (client) in two terminals.

### Environment variables

| Name | Default | Notes |
|---|---|---|
| `MONGO_URI` | required | **Secret.** Use a separate database name for production |
| `JWT_SECRET` | required in production | **Secret.** At least 32 characters |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | required in production | Password is **secret**, at least 8 characters |
| `ADMIN_NAME` | `Match Admin` | |
| `ADMIN_RESET_EXISTING` | `false` | Set `true` for one start only, to reset or promote an existing email |
| `NODE_ENV`, `PORT` | `development`, `3000` | Render sets `PORT` |
| `JWT_EXPIRES_IN` | `7d` | |
| `BALL_INTERVAL_MS` | `2500` | Must be under 3000 in production. Saving a ball takes extra time on top |
| `INNINGS_MAX_OVERS` | `5` | |
| `BALL_RETENTION_HOURS` | `1` | The current cycle is never pruned |
| `DNS_SERVERS` | empty | Leave empty in production |
| `GEMINI_API_KEY` | empty | **Secret.** Without it, templates, keywords and the blocklist are used |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Moderation and questions |
| `GEMINI_COMMENTARY_MODEL` | `gemini-3.1-flash-lite` | Separate model, because free limits are per model |
| `GEMINI_COMMENTARY_DAILY_CAP` | `500` | Calls a day: about one hour of watched play, then templates |
| `GEMINI_QA_DAILY_CAP`, `GEMINI_MODERATION_DAILY_CAP` | `200`, `500` | Calls a day |

## Tests

```bash
npm run typecheck
npm test                          # server, then client
node scripts/load-test.mjs        # 50 clients against the live site, about a minute
```

Server tests use a real in-memory MongoDB replica set, so transactions are tested for real. Gemini is
mocked and no test calls it. The first run may download the MongoDB binary.

**Load test:** from a GitHub Actions machine, 50 clients on the live link received every ball, and the largest
gap between the first and last client was 82 ms against a 1,000 ms limit. Runs from a laptop on weak Wi-Fi
sometimes failed; [docs/LOAD_TEST.md](docs/LOAD_TEST.md) has the full output and how the cause was found.
Anyone with write access can rerun it from the Actions tab.

## Deployment

Render builds `main` with `npm ci --include=dev && npm run build` and runs `npm start`
([render.yaml](render.yaml)). The Free plan has real limits: one instance, sleep after 15 idle
minutes, and 750 hours a month. The match pauses while asleep and resumes from the saved `seq`. An
uptime monitor calling `/api/health` every 10 minutes helps keep it awake.

## Scaling to 100,000 fans (not built)

The first thing to break is the single Node process: every ball would mean 100,000 socket writes,
and mass reconnects would all query the database for replay. The order I would fix it in:

1. Publish each ball to Redis and run several WebSocket instances, each sending to its own fans.
2. Move the simulator to its own worker. The lease already stops two workers bowling at once.
3. Keep recent balls in Redis so reconnects do not hit MongoDB, and add random delay to reconnects.
4. Send score and leaderboard updates less often than balls.
5. Move chat rate limits from memory to Redis, and moderation to a queue.

## Known limitations

- Locks and rate limits live in one process's memory, so run one instance.
- A deploy pauses the match for about 20 seconds (80 seconds once) while the new process takes over. No ball is lost.
- Rate limits reset on restart. Login and sign-up have no rate limit yet.
- The next innings starts at once, so if an innings ends early, over 1 of the next one never opens for predictions.
- The commentary check catches common mistakes, not every possible wrong phrase. Commentary never feeds the score.
- Without Gemini, Ask understands only a fixed list of words and refuses the rest, so unusual wording may be refused.
- Players and results are simulated; this is not a real match.

**Dependency advisories.** At the last `npm audit --omit=dev` review, `mongodb`/`mongoose` and `zod` had
findings that need breaking major upgrades. The affected features (OIDC login, custom driver timeouts,
constrained collection schemas) are not used here. The upgrades are deferred; details are in [AI_NOTES.md](AI_NOTES.md).
