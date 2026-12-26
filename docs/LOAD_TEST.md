# Load test: 50 clients on the live link

What the brief asks for: 50 clients on the live link, every ball reaching every client within
1 second, and a reconnecting client getting every missed ball in order before live ones.

Run it yourself (about one minute):

```bash
npm ci
node scripts/load-test.mjs                                                  # live URL, 50 clients, 20 balls
node scripts/load-test.mjs wss://krikbuzz-live-3o4z.onrender.com/ws 50 40   # longer run
```

The exit code is 0 only if every check passes.

## What is measured

- **Spread:** for one ball, the time between the first client and the last client receiving it.
  Every time comes from the same computer, so no clock sync is needed. This is the pass/fail number.
- **Age:** receive time minus the ball's server timestamp. The stamp is taken before the database
  commit, so this covers saving, broadcasting and the network. The server clock is estimated from the
  HTTP `Date` header, which only has 1-second resolution, so read it as approximate.
- **Reconnect:** 5 clients drop mid-run, miss at least 4 balls, and return with `since=<last seq>`.
  Each missed ball must arrive once, in order, and before the `live` marker.

## Results

All clients ran on one laptop in India against the Render Free instance.

### Run 1: 40 balls, 27 Dec 2026 01:23 IST

```text
Krikbuzz Live load test
Started:  2026-12-26T19:53:34.377Z
Target:   wss://krikbuzz-live-3o4z.onrender.com/ws (match "demo")
Clients:  50, balls: 40, limit: 1000 ms

Service healthy after 1068 ms
Latest seq is 38046; estimated server clock offset -84 ms
50 clients connected and live
Measuring seq 38048..38087

Dropped 5 clients at seq 38058, 38058, 38058, 38058, 38058
Reconnected with last seq: 20/20 missed balls replayed in order before live

Results
  Deliveries:            2000/2000 (every seq, every client)
  Spread across clients: p50 23 ms, p95 211 ms, max 406 ms
  Age vs server stamp:   p50 310 ms, p95 503 ms, max 773 ms (approximate, +/- 500 ms clock error)
  Gap between balls:     p50 2926 ms, max 3069 ms
  Reconnect replay:      20/20 missed balls recovered
  Problems:              0

PASS (2026-12-26T19:55:37.398Z)
```

### Run 2: 20 balls, after the predictions release, 27 Dec 2026 01:30 IST

```text
Krikbuzz Live load test
Started:  2026-12-26T20:00:05.051Z
Target:   wss://krikbuzz-live-3o4z.onrender.com/ws (match "demo")
Clients:  50, balls: 20, limit: 1000 ms

Service healthy after 1112 ms
Latest seq is 38175; estimated server clock offset -84 ms
50 clients connected and live
Measuring seq 38177..38196

Dropped 5 clients at seq 38182, 38182, 38182, 38182, 38182
Reconnected with last seq: 20/20 missed balls replayed in order before live

Results
  Deliveries:            1000/1000 (every seq, every client)
  Spread across clients: p50 17 ms, p95 171 ms, max 214 ms
  Age vs server stamp:   p50 227 ms, p95 386 ms, max 438 ms (approximate, +/- 500 ms clock error)
  Gap between balls:     p50 2851 ms, max 3013 ms
  Reconnect replay:      20/20 missed balls recovered
  Problems:              0

PASS (2026-12-26T20:01:10.864Z)
```
