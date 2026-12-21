/**
 * Standalone WebSocket smoke test for Krikbuzz Live.
 * Verifies:
 *  1. Initial connect (since=0): complete contiguous expected replay interval
 *     (accounting for resync responses if history was pruned) + 5 new live balls.
 *  2. Reconnect (older since): complete contiguous replay of missed balls
 *     with zero gaps and zero duplicates + 2 new live balls.
 *
 * Usage: node scripts/test-websocket.mjs
 */
import { WebSocket } from 'ws';

const BASE_HTTP = process.env.TEST_HTTP_URL ?? 'http://localhost:3000';
const BASE_WS = process.env.TEST_WS_URL ?? 'ws://localhost:3000/ws';
const MATCH_ID = process.env.TEST_MATCH_ID ?? 'demo';
const TIMEOUT_MS = 30_000;

async function fetchMatchMeta() {
  const res = await fetch(`${BASE_HTTP}/api/matches`);
  if (!res.ok) {
    throw new Error(`GET /api/matches failed with HTTP ${res.status}`);
  }
  const data = await res.json();
  const match = data.matches?.find((m) => m.id === MATCH_ID);
  if (!match) {
    throw new Error(`Match "${MATCH_ID}" not found in GET /api/matches`);
  }
  return {
    seq: match.seq,
    oldestRetainedSeq: match.oldestRetainedSeq ?? 1,
  };
}

function runSession({ label, since, initialMeta, targetLiveCount }) {
  return new Promise((resolve, reject) => {
    const url = `${BASE_WS}?matchId=${encodeURIComponent(MATCH_ID)}&since=${since}`;
    console.log(`\n=== ${label} ===`);
    console.log(
      `Connecting to ${url} (server seq=${initialMeta.seq}, oldestRetainedSeq=${initialMeta.oldestRetainedSeq})`
    );

    const ws = new WebSocket(url);
    const seenSeqs = new Set();
    let expectedReplayStart =
      since < initialMeta.oldestRetainedSeq - 1
        ? initialMeta.oldestRetainedSeq
        : since + 1;
    let expectedReplayEnd = initialMeta.seq;
    let sawResync = false;
    let prevSeq = null;
    let replayedCount = 0;
    let liveCount = 0;
    let sampleBallPayload = null;
    let sampleScorePayload = null;

    const fail = (message) => {
      clearTimeout(timer);
      ws.close();
      reject(new Error(`${label}: ${message}`));
    };

    const timer = setTimeout(() => {
      ws.terminate();
      reject(
        new Error(
          `${label}: Timed out after ${TIMEOUT_MS}ms waiting for ${targetLiveCount} live events`
        )
      );
    }, TIMEOUT_MS);

    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`${label}: WebSocket error: ${err.message}`));
    });

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());

      if (msg.type === 'resync') {
        sawResync = true;
        // Start a fresh contiguous segment from the resync boundary
        prevSeq = null;
        seenSeqs.clear();
        replayedCount = 0;
        if (typeof msg.match?.oldestRetainedSeq === 'number') {
          expectedReplayStart = msg.match.oldestRetainedSeq;
        }
        if (typeof msg.seq === 'number') {
          expectedReplayEnd = msg.seq;
        }
        console.log(
          `[RESYNC] server seq=${msg.seq}, oldestRetainedSeq=${expectedReplayStart}, status=${msg.match?.status}`
        );
        return;
      }

      if (msg.type === 'score') {
        const activeInnings = msg.match?.innings === 2 ? msg.match?.innings2 : msg.match?.innings1;
        console.log(
          `[SCORE] seq=${msg.seq} | inn=${msg.match?.innings} ${msg.match?.battingTeam} ${activeInnings?.runs}/${activeInnings?.wickets} (${activeInnings?.oversDisplay})`
        );
        if (!sampleScorePayload) {
          sampleScorePayload = msg;
        }
        return;
      }

      if (msg.type !== 'ball') {
        console.log(`[${msg.type.toUpperCase()}]`, JSON.stringify(msg));
        return;
      }

      if (!sampleBallPayload) {
        sampleBallPayload = msg;
      }

      if (seenSeqs.has(msg.seq)) {
        fail(`Duplicate seq ${msg.seq} received`);
        return;
      }
      seenSeqs.add(msg.seq);

      if (prevSeq === null) {
        if (msg.seq !== expectedReplayStart) {
          fail(
            `Expected first ball seq=${expectedReplayStart} (since=${since}, resync=${sawResync}), got seq=${msg.seq}`
          );
          return;
        }
      } else if (msg.seq !== prevSeq + 1) {
        fail(`Gap or out-of-order seq: expected ${prevSeq + 1}, got ${msg.seq}`);
        return;
      }
      prevSeq = msg.seq;

      const totalRuns = (msg.batterRuns ?? 0) + (msg.extraRuns ?? 0);
      const isLive = msg.seq > expectedReplayEnd;
      if (isLive) {
        liveCount += 1;
      } else {
        replayedCount += 1;
      }

      console.log(
        `[${isLive ? 'LIVE' : 'REPLAY'}] seq=${msg.seq} over=${msg.over}.${msg.ballInOver} runs=${totalRuns} (bat=${msg.batterRuns}, extra=${msg.extraRuns} ${msg.extraType})`
      );

      if (liveCount >= targetLiveCount) {
        // Verify complete expected replay interval [expectedReplayStart .. expectedReplayEnd]
        for (let s = expectedReplayStart; s <= expectedReplayEnd; s++) {
          if (!seenSeqs.has(s)) {
            fail(`Missing seq ${s} in expected replay interval [${expectedReplayStart}..${expectedReplayEnd}]`);
            return;
          }
        }

        clearTimeout(timer);
        ws.close(1000, 'Test complete');
        resolve({
          replayedCount,
          liveCount,
          lastSeq: prevSeq,
          expectedReplayStart,
          expectedReplayEnd,
          sawResync,
          sampleBallPayload,
          sampleScorePayload,
        });
      }
    });

    ws.on('close', (code, reason) => {
      if (liveCount < targetLiveCount) {
        clearTimeout(timer);
        reject(
          new Error(
            `${label}: Closed unexpectedly (code=${code}, reason=${reason.toString()}) after ${liveCount}/${targetLiveCount} live events`
          )
        );
      }
    });
  });
}

async function main() {
  const initialMeta = await fetchMatchMeta();

  // 1. Connect with since=0, replay complete retained interval, and wait for 5 new live events
  const firstRun = await runSession({
    label: 'Test 1: Initial connect (since=0) + 5 live balls',
    since: 0,
    initialMeta,
    targetLiveCount: 5,
  });

  // 2. Reconnect with an older since to verify complete missed-event replay + transition to live
  const reconnectSince = Math.max(0, firstRun.lastSeq - 4);
  const reconnectMeta = await fetchMatchMeta();
  const secondRun = await runSession({
    label: `Test 2: Reconnect replay (since=${reconnectSince}) + 2 live balls`,
    since: reconnectSince,
    initialMeta: reconnectMeta,
    targetLiveCount: 2,
  });

  console.log('\n=== Verification Summary ===');
  console.log(
    `Test 1: interval=[${firstRun.expectedReplayStart}..${firstRun.expectedReplayEnd}] replayed=${firstRun.replayedCount}, live=${firstRun.liveCount}, resync=${firstRun.sawResync}, lastSeq=${firstRun.lastSeq}`
  );
  console.log(
    `Test 2: interval=[${secondRun.expectedReplayStart}..${secondRun.expectedReplayEnd}] replayed=${secondRun.replayedCount}, live=${secondRun.liveCount}, resync=${secondRun.sawResync}, lastSeq=${secondRun.lastSeq}`
  );
  console.log('\nSample ball payload keys:', Object.keys(firstRun.sampleBallPayload));
  console.log('Sample ball payload:', JSON.stringify(firstRun.sampleBallPayload, null, 2));
  if (firstRun.sampleScorePayload) {
    console.log('\nSample score payload:', JSON.stringify(firstRun.sampleScorePayload, null, 2));
  }
}

main().catch((err) => {
  console.error('\nWebSocket verification failed:', err.message);
  process.exit(1);
});
