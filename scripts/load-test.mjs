/**
 * 50-client WebSocket load test for Krikbuzz Live.
 *
 * Proves two things against a running server (normally the live URL):
 *  1. Fan-out: every live ball reaches every client within 1000 ms, with no gap,
 *     duplicate or out-of-order seq on any client.
 *  2. Reconnect replay: clients that drop mid-run and return with their last seq get
 *     every missed ball, in order and without duplicates, before any live ball.
 *
 * Usage: node scripts/load-test.mjs [wss-url] [clients=50] [balls=20]
 * Exit code is 0 only when every check passes.
 *
 * How latency is measured:
 *  - "Spread" = latest receive minus earliest receive of one ball across all clients.
 *    All receive times come from this machine's clock, so it needs no clock sync.
 *  - "Age" = receive time minus the ball's server timestamp. The server clock is
 *    estimated from the HTTP Date header (1 s resolution), so treat it as approximate.
 *    The timestamp is set before the database commit, so age includes commit time.
 */
import { WebSocket } from 'ws';

const WS_URL = process.argv[2] ?? 'wss://krikbuzz-live-3o4z.onrender.com/ws';
const CLIENTS = Number(process.argv[3] ?? 50);
const BALLS = Number(process.argv[4] ?? 20);
const MATCH_ID = process.env.TEST_MATCH_ID ?? 'demo';
const LIMIT_MS = 1000;
const RECONNECT_CLIENTS = Math.min(5, CLIENTS - 1);
const DROP_AFTER_BALLS = Math.floor(BALLS / 4);
const MISS_BALLS = 4;
const WAKE_TIMEOUT_MS = 180_000;
const MAX_SECONDS_PER_BALL = 6;

if (!Number.isInteger(CLIENTS) || CLIENTS < 2 || !Number.isInteger(BALLS) || BALLS < 12) {
  console.error('Need clients >= 2 and balls >= 12');
  process.exit(2);
}

const wsBase = new URL(WS_URL);
if (wsBase.pathname === '/') wsBase.pathname = '/ws';
const httpBase = `${wsBase.protocol === 'wss:' ? 'https:' : 'http:'}//${wsBase.host}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const fail = (msg) => {
  if (failures.length < 20) console.error(`  FAIL ${msg}`);
  failures.push(msg);
};

function percentile(values, p) {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}
const fmt = (n) => `${Math.round(n)} ms`;

async function wakeService() {
  const start = Date.now();
  while (Date.now() - start < WAKE_TIMEOUT_MS) {
    try {
      const res = await fetch(`${httpBase}/api/health`, { signal: AbortSignal.timeout(30_000) });
      if (res.ok && (await res.json()).status === 'ok') return Date.now() - start;
    } catch {
      // Still waking up; try again.
    }
    await sleep(2000);
  }
  throw new Error(`Service did not become healthy within ${WAKE_TIMEOUT_MS / 1000}s`);
}

/** Averages several Date headers. Date truncates to whole seconds, so add half a second. */
async function estimateClockOffset() {
  const offsets = [];
  for (let i = 0; i < 8; i++) {
    const t0 = Date.now();
    const res = await fetch(`${httpBase}/api/health`);
    const t1 = Date.now();
    await res.text();
    const serverMs = Date.parse(res.headers.get('date') ?? '');
    if (Number.isFinite(serverMs)) offsets.push(serverMs + 500 - (t0 + t1) / 2);
    await sleep(130);
  }
  return offsets.length ? offsets.reduce((a, b) => a + b, 0) / offsets.length : 0;
}

async function fetchLatestSeq() {
  const res = await fetch(`${httpBase}/api/matches`);
  if (!res.ok) throw new Error(`GET /api/matches returned ${res.status}`);
  const match = (await res.json()).matches?.find((m) => m.id === MATCH_ID);
  if (!match) throw new Error(`Match "${MATCH_ID}" not found`);
  return match.seq;
}

/** One simulated fan. `received` maps seq -> { at, live } and survives a reconnect. */
class Client {
  constructor(id, since) {
    this.id = id;
    this.lastSeq = since;
    this.received = new Map();
    this.liveFrom = null;
    this.closing = false;
    this.dropped = false;
  }

  connect() {
    this.closing = false;
    this.isLive = false;
    const url = new URL(wsBase);
    url.searchParams.set('matchId', MATCH_ID);
    url.searchParams.set('since', String(this.lastSeq));
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error(`client ${this.id}: no "live" in 30s`)), 30_000);
      ws.on('message', (raw) => {
        const at = Date.now();
        if (this.closing) return;
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball') {
          this.onBall(msg, at);
        } else if (msg.type === 'resync') {
          fail(`client ${this.id}: unexpected resync (${msg.reason})`);
        } else if (msg.type === 'live') {
          this.isLive = true;
          this.liveFrom = msg.seq;
          clearTimeout(timer);
          resolve();
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`client ${this.id}: ${err.message}`));
      });
      ws.on('close', (code) => {
        if (!this.closing) fail(`client ${this.id}: socket closed unexpectedly (code ${code})`);
      });
    });
  }

  onBall(msg, at) {
    if (this.received.has(msg.seq)) {
      fail(`client ${this.id}: duplicate seq ${msg.seq}`);
      return;
    }
    if (msg.seq !== this.lastSeq + 1) {
      fail(`client ${this.id}: expected seq ${this.lastSeq + 1}, got ${msg.seq}`);
    }
    this.received.set(msg.seq, { at, live: this.isLive, ts: Date.parse(msg.timestamp) });
    this.lastSeq = Math.max(this.lastSeq, msg.seq);
  }

  close() {
    this.closing = true;
    this.ws?.close(1000, 'load test');
  }
}

async function waitFor(check, timeoutMs, label) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await sleep(25);
  }
}

async function main() {
  console.log(`Krikbuzz Live load test`);
  console.log(`Started:  ${new Date().toISOString()}`);
  console.log(`Target:   ${wsBase.href} (match "${MATCH_ID}")`);
  console.log(`Clients:  ${CLIENTS}, balls: ${BALLS}, limit: ${LIMIT_MS} ms\n`);

  console.log(`Service healthy after ${fmt(await wakeService())}`);
  const clockOffset = await estimateClockOffset();
  const since = await fetchLatestSeq();
  console.log(`Latest seq is ${since}; estimated server clock offset ${fmt(clockOffset)}`);

  const clients = Array.from({ length: CLIENTS }, (_, i) => new Client(i + 1, since));
  await Promise.all(clients.map((c) => c.connect()));
  console.log(`${CLIENTS} clients connected and live`);

  // Measure from the first ball that nobody can have received through replay.
  const firstSeq = Math.max(...clients.map((c) => c.liveFrom)) + 1;
  const lastSeq = firstSeq + BALLS - 1;
  const steady = clients.slice(RECONNECT_CLIENTS);
  const droppers = clients.slice(0, RECONNECT_CLIENTS);
  const budget = BALLS * MAX_SECONDS_PER_BALL * 1000;
  console.log(`Measuring seq ${firstSeq}..${lastSeq}\n`);

  // Reconnect scenario runs while the other clients keep receiving.
  const dropSeq = firstSeq + DROP_AFTER_BALLS;
  await waitFor(() => clients.every((c) => c.lastSeq >= dropSeq), budget, `seq ${dropSeq}`);
  for (const c of droppers) {
    c.dropped = true;
    c.close();
    c.droppedAt = c.lastSeq;
  }
  console.log(`Dropped ${droppers.length} clients at seq ${droppers.map((c) => c.droppedAt).join(', ')}`);
  const missedThrough = Math.max(...droppers.map((c) => c.droppedAt)) + MISS_BALLS;
  await waitFor(() => steady[0].lastSeq >= missedThrough, budget, `seq ${missedThrough}`);
  await Promise.all(droppers.map((c) => c.connect()));

  let replayedTotal = 0;
  for (const c of droppers) {
    let replayed = 0;
    for (let s = c.droppedAt + 1; s <= missedThrough; s++) {
      const got = c.received.get(s);
      if (!got) fail(`client ${c.id}: missed seq ${s} was not replayed`);
      else if (got.live) fail(`client ${c.id}: missed seq ${s} arrived after the live marker`);
      else replayed += 1;
    }
    replayedTotal += replayed;
    c.replayedThrough = c.lastSeq;
  }
  console.log(
    `Reconnected with last seq: ${replayedTotal}/${droppers.length * MISS_BALLS} missed balls replayed in order before live\n`
  );

  // A stalled client must surface as missing balls below, not as an endless wait.
  await waitFor(() => clients.some((c) => c.lastSeq >= lastSeq), budget, `seq ${lastSeq}`);
  await sleep(3000);
  clients.forEach((c) => c.close());

  const spreads = [];
  const ages = [];
  const worstAges = [];
  const firstArrivals = [];
  let deliveries = 0;
  for (let seq = firstSeq; seq <= lastSeq; seq++) {
    const times = [];
    let ts = null;
    for (const c of clients) {
      const got = c.received.get(seq);
      if (!got) {
        fail(`client ${c.id}: never received seq ${seq}`);
        continue;
      }
      deliveries += 1;
      ts = got.ts;
      // Replayed balls were missed on purpose, so they carry no fan-out timing.
      if (got.live) times.push(got.at);
    }
    if (times.length === 0) continue;
    const spread = Math.max(...times) - Math.min(...times);
    spreads.push(spread);
    firstArrivals.push(Math.min(...times));
    if (spread > LIMIT_MS) fail(`seq ${seq}: spread ${fmt(spread)} is over ${LIMIT_MS} ms`);
    const ballAges = times.map((t) => t + clockOffset - ts);
    ages.push(...ballAges);
    worstAges.push(Math.max(...ballAges));
  }
  const intervals = firstArrivals.slice(1).map((t, i) => t - firstArrivals[i]);

  console.log('Results');
  console.log(`  Deliveries:            ${deliveries}/${CLIENTS * BALLS} (every seq, every client)`);
  console.log(`  Spread across clients: p50 ${fmt(percentile(spreads, 50))}, p95 ${fmt(percentile(spreads, 95))}, max ${fmt(Math.max(...spreads))}`);
  console.log(`  Age vs server stamp:   p50 ${fmt(percentile(ages, 50))}, p95 ${fmt(percentile(ages, 95))}, max ${fmt(Math.max(...worstAges))} (approximate, +/- 500 ms clock error)`);
  console.log(`  Gap between balls:     p50 ${fmt(percentile(intervals, 50))}, max ${fmt(Math.max(...intervals))}`);
  console.log(`  Reconnect replay:      ${replayedTotal}/${droppers.length * MISS_BALLS} missed balls recovered`);
  console.log(`  Problems:              ${failures.length}`);
  console.log(`\n${failures.length === 0 ? 'PASS' : 'FAIL'} (${new Date().toISOString()})`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`\nFAIL ${err.message}`);
  process.exit(1);
});
