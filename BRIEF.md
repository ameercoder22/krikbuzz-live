# Krikbuzz Live: Problem Brief

Round 2, Full Stack Developer (Build). This file holds the organisers' requirements only.
Our design decisions are in BLUEPRINT.md. **If the two conflict, this file wins.**

## Submission
- Deadline: treat as **26 Dec 2026, 11:59 PM IST** (rules say 26, email says 27; confirm with organisers).
- Submit: GitHub repo, live link, and 3 lines on what was built. Then the AI walkthrough (15–20 min, one attempt).
- Solo. Any AI tools. Fresh repo started on or after 21 Dec; commit history is read.
- Keep the live link up until 31 Jan 2027.

## Overview
A mobile-first, real-time cricket match centre. The score must update in under a second for everyone,
a fan who loses network must catch up without missing a ball, and the app should feel alive with
commentary, predictions and chat.

## Architecture expected
- Web client: live scoreboard, ball-by-ball feed, predictions, leaderboard, fan chat, "Ask the match".
- API (auth, matches, predictions, chat, ask) and a WebSocket hub that sends every ball to every fan.
- A ball simulator driving an always-live demo match with id `demo`: at least one ball every 3 seconds, looping forever.
- Persistent storage for users, balls, predictions and chat. An LLM for commentary, Q&A and moderation.

## Required contract (used by their tests)
- `GET /api/health` → `{ "status": "ok" }`
- `POST /api/auth/signup` `{email,password,name}` and `POST /api/auth/login` `{email,password}` → `{ "token": "...", "user": {...} }`. Bearer token auth.
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>` → `{ "balls": [...] }`, every ball after `seq`.
- WebSocket `/ws?matchId=<id>&since=<seq>`; every ball is a JSON message with `"type": "ball"` and an increasing integer `"seq"`.
- `POST /api/matches/:id/predictions` `{innings, over, bucket}`, bucket `0-5`, `6-10` or `11+`.
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` `{text}`
- `POST /api/matches/:id/ask` `{question}` → `{ "answer": "..." }`
- `POST /api/matches/:id/simulate` is admin only.

## Mandatory requirements
- **M1 Auth and roles:** sign up, log in; fan and admin roles enforced on the server.
- **M2 Live feed:** every delivery stored with a sequence number; runs, wickets, overs (legal balls only) and run rate, correct to the ball.
- **M3 Realtime:** fan-out to every fan of a match within 1 second; a reconnecting client sends its last `seq` and gets every missed ball, in order, before live ones.
- **M4 Predictions:** before each over, fans predict the runs bucket for the next over. Locked when the over starts, one per fan per over, scored after the over (10 right bucket, 3 next one). Live leaderboard.
- **M5 Fan chat:** realtime per match, 5 messages per 10 seconds, AI moderation that blocks abuse (HTTP 422).
- **M6 AI:** (a) one line of AI commentary for every ball, from ball data only, never blocking the live feed; (b) "Ask the match" answers from stored data, never invents a number, refuses what the data can't answer.
- **M7 Product quality:** responsive mobile UI; loading, empty and error states; keyboard and screen-reader basics.

## Good to have
- G1: scale the WebSocket hub across 2 instances with Redis pub/sub.
- G2: AI innings summary with 3 highlights when an innings ends.

## Bonus (+30)
Wicket push notifications. PWA with offline scorecard. Voice "Ask the match".

## Scoring
| Area | What they look for | Points |
|---|---|---:|
| Auth and roles | Secure auth, server-side roles | 10 |
| Live feed and data model | Sequenced balls, replay, correct scorecard | 12 |
| Realtime | 50 clients on the live link, every ball within 1 s; reconnect replay | 20 |
| Predictions and leaderboard | Locking, scoring, no double predictions | 15 |
| Fan chat | Realtime, rate limit, AI moderation | 10 |
| AI features | Grounded commentary and answers, guardrails | 18 |
| Engineering | Contract tests, unit tests, docs, commits, UX | 15 |

Walkthrough topics: code structure, what broke and how it was fixed, where AI helped, how a reconnecting fan gets missed balls, how AI is stopped from inventing stats, what breaks first at 100,000 fans.
