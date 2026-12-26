# Submission

1. Krikbuzz Live is a mobile-first, real-time cricket match centre: every ball is saved in a transaction with a sequence number and sent to all fans over WebSocket, and a fan who reconnects gets every missed ball in order (finished matches are kept for an hour).
2. Fans predict each over (locked by its first ball, scored automatically, live leaderboard) and talk in a rate-limited, AI-moderated chat.
3. Gemini writes ball commentary that is checked against the ball's data, and "Ask the match" lets the model choose only the question type while code computes every number, so it cannot invent stats.

- Repository: https://github.com/ameercoder22/krikbuzz-live
- Live: https://krikbuzz-live-3o4z.onrender.com
