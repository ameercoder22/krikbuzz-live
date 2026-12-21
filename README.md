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

| Variable | Secret? | Default | Notes |
|---|---|---|---|
| `NODE_ENV` | No | `development` | Set explicitly to `production` on Render |
| `PORT` | No | `3000` | Provided automatically by Render |
| `MONGO_URI` | **Yes** | *(required)* | MongoDB Atlas replica-set URI (use a separate production database name, e.g. `krikbuzz_prod`) |
| `JWT_SECRET` | **Yes** | *(required in prod)* | Must be ≥ 32 chars and not a placeholder in production |
| `JWT_EXPIRES_IN` | No | `7d` | JWT token lifetime |
| `ADMIN_EMAIL` | No | *(required in prod)* | Seeded admin account email (no placeholder in production) |
| `ADMIN_PASSWORD` | **Yes** | *(required in prod)* | Seeded admin password (≥ 8 chars, no placeholder in production) |
| `ADMIN_NAME` | No | `Match Admin` | Display name for seeded admin |
| `ADMIN_RESET_EXISTING` | No | `false` | Single-boot opt-in only: set to `true` for one boot to reset password & promote a pre-registered email, then set back to `false` |
| `BALL_INTERVAL_MS` | No | `2500` | Must be `< 3000` ms in production |
| `INNINGS_MAX_OVERS` | No | `5` | Configurable innings cap for demo cycles |
| `BALL_RETENTION_HOURS` | No | `1` | Completed cycles older than this are pruned; active cycle is never deleted |
| `DNS_SERVERS` | No | *(empty)* | Leave unset in production to use Render's normal DNS; defaults to `8.8.8.8,1.1.1.1` only in `development` |
| `GEMINI_API_KEY` | **Yes** | *(empty)* | Optional until AI milestone |
| `GEMINI_COMMENTARY_DAILY_CAP` | No | `500` | Daily cap for commentary calls |
| `GEMINI_QA_DAILY_CAP` | No | `200` | Daily cap for Ask-the-Match calls |
| `GEMINI_MODERATION_DAILY_CAP` | No | `500` | Daily cap for chat moderation calls |

## Architecture & Limits

- **Single-Instance Requirement:** The in-process per-match mutex (`withMatchLock`) serializes ball generation, prediction checks, reconciliation, and retention pruning. A MongoDB-backed simulator lease with a monotonically increasing fencing token (`SimulatorLease`) protects against brief two-instance overlap during rolling deploys, but normal operation relies on running **a single server instance**.
- **Atomic Sequencing:** Every delivery verifies the active simulator lease, inserts a `Ball`, updates `Match`, and scores/voids `Prediction`s inside a single MongoDB transaction. Startup and post-failure reconciliation (`reconcileMatchState` / `reconcileInsideLock`) repairs `Match` if it ever falls behind active-cycle `Ball`s without ever lowering or reusing `seq`.
- **Ordered Replay-to-Live (`/ws?matchId=<id>&since=<seq>`):** Sockets register in `REPLAYING` state before querying MongoDB, receive `resync` if `since < oldestRetainedSeq - 1` or `since > match.seq`, replay retained balls in batches, flush buffered live events (`ball`, `score`, coalesced `leaderboard`, `commentary`, `chat`) without duplicates, and transition to `LIVE`.
- **Known Limitations:**
  - Innings and cycle transitions are instant. If an innings ends early (all out or target chased), the prediction window for `innings 2, over 1` (or `cycle + 1, over 1`) never opens for that transition.
  - During a rolling deploy handover, an outgoing owner may still purge expired, completed cycles.

## Deploying on Render Free

One Render Free Web Service serves the REST API, `/ws`, and (once built) the static React client from a single URL at ₹0/month.

- **Service Type:** Web Service (Node)
- **Plan:** Free
- **Root Directory:** `.` (repository root)
- **Build Command:** `npm ci --include=dev && npm run build` *(installs devDependencies such as TypeScript so `tsc` can compile `server/src` to `server/dist`)*
- **Start Command:** `npm start` *(runs `node dist/index.js` in `server/`, binding `0.0.0.0:$PORT`)*
- **Health Check Path:** `/api/health` *(returns `{"status":"ok"}` without touching MongoDB)*
- **MongoDB Atlas Setup:**
  - Use a **separate production database name** in `MONGO_URI` (e.g. `/krikbuzz_prod`) so development runs do not mix with production data.
  - Configure **Atlas Network Access** to allow Render's outbound IPs (or `0.0.0.0/0` on Atlas Free Tier with strong DB credentials).
  - Leave `DNS_SERVERS` unset in production so Render uses its native DNS resolver.

### Render Free Tier Behavior & Limits

- **Idle spin-down:** Spins down after **15 minutes** without inbound HTTP requests or inbound WebSocket messages.
- **Wake time:** Takes about **1 minute** to wake after spin-down.
- **Restarts & ephemeral filesystem:** Render can restart the container at any time and does not persist local disk files; all durable state (`Match`, `Ball`, `SimulatorLease`, `User`, `Prediction`, `ChatMessage`) is stored in MongoDB Atlas.
- **Simulator & replay across restarts/wakes:** The simulator pauses while the service is asleep and resumes from MongoDB state (`Match.seq` and `Match.cycle`) on wake. Reconnect replay ensures no balls are lost across a restart or wake.
- **Keeping the service warm:** A free external uptime monitor calling `/api/health` at least every 10 minutes keeps the service warm.
- **Monthly quota & instance count:** **750 free instance hours per workspace** per month, **single instance** only. Continuous uptime is not guaranteed on the Free tier.

### Known Dependency Advisories

`npm audit --omit=dev` currently reports three production package findings (`mongodb`, `mongoose`, `zod`) whose fixes require breaking major upgrades—revisit with Mongoose 9 / zod 4 after submission:

- **`mongodb` / `mongoose` (`GHSA-qmhq-mh7j-xr7c`, `GHSA-77w5-j825-v4qm`, `GHSA-c5cf-gf4q-92vj`, Critical):** OIDC human-callback auth is not used; custom driver `timeoutMS` cancellation is not configured; Atlas SRV redirect would require DNS control over the Atlas domain.
- **`zod` (`GHSA-mrhx-c7xc-m3w5`, High):** All schemas validate flat scalar fields with no constrained collection schemas, and Express caps JSON bodies at 100 KB.
- **Dev-only advisories** (`vitest`, `vite`, `tinypool`, `esbuild`, `mongodb-memory-server`): Excluded from production runtime and tracked in `AI_NOTES.md`.
