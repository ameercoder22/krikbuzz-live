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

Runs 1 to 3 used 50 clients on one laptop in India. Run 4 used a GitHub Actions machine, so it does not
depend on a home network. All ran against the Render Free instance.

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

### Run 3: 20 balls, final version with chat and AI, 27 Dec 2026 02:15 IST

```text
Krikbuzz Live load test
Started:  2026-12-26T20:45:32.874Z
Target:   wss://krikbuzz-live-3o4z.onrender.com/ws (match "demo")
Clients:  50, balls: 20, limit: 1000 ms

Service healthy after 1138 ms
Latest seq is 39080; estimated server clock offset 64 ms
50 clients connected and live
Measuring seq 39081..39100

Dropped 5 clients at seq 39086, 39086, 39086, 39086, 39086
Reconnected with last seq: 20/20 missed balls replayed in order before live

Results
  Deliveries:            1000/1000 (every seq, every client)
  Spread across clients: p50 22 ms, p95 115 ms, max 278 ms
  Age vs server stamp:   p50 268 ms, p95 386 ms, max 457 ms (approximate, +/- 500 ms clock error)
  Gap between balls:     p50 2868 ms, max 3042 ms
  Reconnect replay:      20/20 missed balls recovered
  Problems:              0

PASS (2026-12-26T20:46:37.881Z)
```

### Run 4: 40 balls from GitHub Actions, 27 Dec 2026 14:06 IST

Started by [.github/workflows/live-load-test.yml](../.github/workflows/live-load-test.yml). An earlier run
the same way, at 14:03 IST, also passed (2,000/2,000 deliveries, 82 ms maximum spread).

```text
Krikbuzz Live load test
Started:  2026-12-27T08:36:36.759Z
Target:   wss://krikbuzz-live-3o4z.onrender.com/ws (match "demo")
Clients:  50, balls: 40, limit: 1000 ms

Service healthy after 383 ms
Latest seq is 54030; estimated server clock offset 84 ms
50 clients connected and live
Measuring seq 54032..54071

Dropped 5 clients at seq 54042, 54042, 54042, 54042, 54042
Reconnected with last seq: 20/20 missed balls replayed in order before live

Results
  Deliveries:            2000/2000 (every seq, every client)
  Spread across clients: p50 8 ms, p95 14 ms, max 58 ms
  Age vs server stamp:   p50 432 ms, p95 504 ms, max 575 ms (approximate, +/- 500 ms clock error)
  Gap between balls:     p50 2842 ms, max 3039 ms
  Reconnect replay:      20/20 missed balls recovered
  Problems:              0

PASS (2026-12-27T08:38:39.797Z)
```

### Failed runs from the laptop, and why

From about 02:34 IST on 27 Dec, most runs from the laptop failed, with spreads up to 2,672 ms, some
closed sockets and one HTTP 520 error. To find the cause:

- The stored ball timestamps stayed regular, so the server kept bowling on time.
- The laptop's TCP retransmission rate was about 2%, on 2.4 GHz Wi-Fi.
- The laptop and GitHub ran the same test **at the same moment** (14:06 IST). GitHub passed with a 58 ms
  maximum spread; the laptop failed with 1,873 ms.

So these failures came from the laptop's connection, not the server. A fan on a poor connection will
also see late balls. After a reconnect, replay sends every missed ball that is still stored.

### An earlier failed run

One run at 02:06 IST failed: all 1,000 deliveries arrived, but two balls had a spread of 1,021 ms and
2,252 ms. The laptop running the 50 clients was also installing and building the project at the time.
The same test run alone minutes later passed (404 ms maximum). The likely cause is the busy
laptop, so close heavy programs before measuring.

## During a deploy

Three deploys were watched, two of them with a client that stayed connected and reconnected by itself.
The match paused for about 80, 20 and 20 seconds while the new process took over, then continued with the next `seq` and no missing balls. The
old connection closed without the server's goodbye message, so the old process probably did not shut
down cleanly and the new one had to wait for its 15 second lease to run out.
