# KRiKBUZZ LIVE — Design System (`DESIGN.md`)

> Extracted directly from the Stitch project **Krikbuzz Live Cricket Center** (`projects/13303043261389187960`), theme **"KRiKBUZZ LIVE — Broadcast Match Centre"**.
> For backend/product rules, [BRIEF.md](BRIEF.md) wins on any conflict with [BLUEPRINT.md](BLUEPRINT.md) or Stitch mockup content.

---

## 1. Overview & Source Reference

- **Stitch Project:** `Krikbuzz Live Cricket Center` (`projects/13303043261389187960`)
- **Theme:** `KRiKBUZZ LIVE — Broadcast Match Centre`
- **Brand Personality:** Authoritative, electric, and immediate — built for ball-by-ball tension without visual clutter.
- **Target Audience:** Live cricket followers, prediction players, and second-screen mobile viewers.
- **Design Style:** High-contrast dark broadcast minimalism — stepped deep navy-charcoal surfaces, crisp 1px hairline borders (`outline-variant` at 30–50% opacity), sharp emerald green live accents, semantic sky-blue/amber/crimson outcome markers, and `tabular-nums` alignment across every numeric telemetry value.
- **Inspected Stitch Assets (17 files total):**
  - Config & system docs: `DESIGN.md`, `tailwind.config.js`
  - Component sticker sheets (5): `components/badge.html`, `components/button.html`, `components/card.html`, `components/input-field.html`, `components/tabs.html`
  - Desktop screens (5, 1280×1024): `Dashboard.html`, `LiveMatchCentre.html`, `Predictions.html`, `Leaderboard.html`, `FanChatAskMatch.html`
  - Mobile screens (5, 390px): `DashboardMobile.html`, `LiveMatchCentreMobile.html`, `PredictionsMobile.html`, `LeaderboardMobile.html`, `FanChatAskMatchMobile.html`

> Note: Stitch combines **Fan Chat** and **Ask the Match AI** into a single screen pair (`FanChatAskMatch.html` dual-column on desktop, stacked on mobile).

---

## 2. Color Palette

All hex values below match Stitch's `DESIGN.md` and `tailwind.config.js` verbatim (`darkMode: 'class'`).

### Brand & Semantic Accents

| Token | Hex | Tailwind Class Example | Intended Usage |
|---|---|---|---|
| `primary` | `#4EDEA3` | `text-primary`, `bg-primary`, `border-primary` | Active CTAs, active nav/tab text, live sync indicators, six highlights |
| `on-primary` | `#003824` | `text-on-primary` | Foreground text/icons on `bg-primary` |
| `primary-container` | `#10B981` | `bg-primary-container` | `LIVE` pill fill, `6` ball chip, primary button hover fill, brand icon badge |
| `on-primary-container` | `#002113` | `text-on-primary-container` | Text/icons on `bg-primary-container` |
| `inverse-primary` | `#006C49` | `text-inverse-primary` | Inverse emerald accent |
| `secondary` | `#7BD0FF` | `text-secondary` | Targets, bowling figures, secondary accents, `FOUR!` label |
| `on-secondary` | `#00354A` | `text-on-secondary` | Foreground on `bg-secondary` |
| `secondary-container` | `#00A6E0` | `bg-secondary-container` | `4` (Four) ball outcome chip, team code badge |
| `on-secondary-container` | `#001E2C` | `text-on-secondary-container` | Foreground on `bg-secondary-container` |
| `tertiary` | `#FFB95F` | `text-tertiary` | Required Run Rate (`RRR`), locked/in-progress badges, `#1` leader highlight |
| `on-tertiary` | `#472A00` | `text-on-tertiary` | Foreground on `bg-tertiary` |
| `tertiary-container` | `#E29100` | `bg-tertiary-container` | `#1 LEADER` pill fill, secondary team badge |
| `on-tertiary-container` | `#2A1700` | `text-on-tertiary-container` | Foreground on `bg-tertiary-container` |
| `error` | `#FFB3AD` | `text-error` | Validation/API errors, 0-pt settled predictions, moderation rejections |
| `on-error` | `#68000A` | `text-on-error` | Foreground on `bg-error` |
| `error-container` | `#930013` | `bg-error-container` | `W` (Wicket) ball outcome chip, destructive/error badge fill |
| `on-error-container` | `#FFDAD7` | `text-on-error-container` | Foreground on `bg-error-container` |

### Surface Hierarchy (Tonal Stepping)

| Token | Hex | Usage |
|---|---|---|
| `surface-container-lowest` | `#060E20` | Persistent desktop sidebar, sticky mobile headers, fixed mobile bottom nav, text input wells, recessed badges |
| `background` / `surface` / `surface-dim` | `#0B1326` | Base app canvas |
| `surface-container-low` | `#131B2E` | Table header row, recessed prediction rows, secondary search input, upcoming cards on mobile |
| `surface-container` | `#171F33` | Default cards, commentary stream, leaderboard container, Fan Chat panel |
| `surface-container-high` | `#222A3D` | Featured live match card, Live Match Centre scoreboard, active prediction card, Ask the Match AI panel, active nav item |
| `surface-container-highest` | `#2D3449` | Default ball chips (`0`, `1`, `2`, `3`), disabled buttons, inactive podium rank badges |
| `surface-bright` | `#31394D` | Interactive card hover lift |

### Text, Outlines & Utility

| Token | Hex | Usage |
|---|---|---|
| `on-surface` / `on-background` / `inverse-surface` | `#DAE2FD` | Primary cool-white text |
| `inverse-on-surface` | `#283044` | Text on inverse surfaces |
| `on-surface-variant` | `#BBCABF` | Secondary metadata, labels, inactive nav/tabs |
| `outline` | `#86948A` | Input placeholders, disabled text |
| `outline-variant` / `surface-variant` | `#3C4A42` | 1px hairline borders (commonly `/30`, `/40`, `/50`, `/60`) |
| `shadow` / `scrim` | `#000000` | Scrims / minimal shadows |

### Ball Outcome Chip Mapping

| Outcome | Background | Foreground | Notes |
|---|---|---|---|
| `6` (Six) | `bg-primary-container` (`#10B981`) | `text-on-primary-container` (`#002113`) | Bold emerald badge |
| `4` (Four) | `bg-secondary-container` (`#00A6E0`) | `text-on-secondary-container` (`#001E2C`) | Sky blue badge |
| `W` (Wicket) | `bg-error-container` (`#930013`) | `text-on-error-container` (`#FFDAD7`) | Broadcast crimson badge |
| `0` (Dot) | `bg-surface-container-highest` (`#2D3449`) | `text-on-surface-variant` (`#BBCABF`) | Muted neutral chip |
| `1`–`3` / `5` | `bg-surface-container-highest` (`#2D3449`) | `text-on-surface` (`#DAE2FD`) | Standard neutral chip |
| Extras (`Wd`, `Nb`, `B`, `Lb`) | `bg-surface-container-highest` with `border border-tertiary/50` | `text-tertiary` (`#FFB95F`) | Visually distinct without altering `ballInOver` (`legalBallsInOver + 1`) |
| Pending legal slot | Transparent with `border border-dashed border-primary/60` | `text-primary` (`#4EDEA3`) | Remaining legal balls in active over |

---

## 3. Typography

### Font Families (Google Fonts)

- **Display / Headline:** `"Wix Madefor Display", sans-serif` — weights `600`, `700`
- **Title / Body / Label:** `"Radio Canada Big", sans-serif` — weights `400`, `600`
- **Mono / Telemetry:** `"Source Code Pro", monospace` — weight `600` (**always** pair with `tabular-nums`)
- **Icons:** `Material Symbols Outlined` (`dashboard`, `sports_cricket`, `bolt`, `leaderboard`, `forum`, `search`, `send`, `lock`, `timer`, `check_circle`, `verified`, `auto_awesome`)

### Type Scale Tokens

| Token | Font Family | Size | Line Height | Letter Spacing | Weight |
|---|---|---|---|---|---|
| `display-lg` | Wix Madefor Display | `48px` | `52px` | `-0.75px` | `700` |
| `display-lg-mobile` | Wix Madefor Display | `32px` | `36px` | `-0.5px` | `700` |
| `display-md` | Wix Madefor Display | `36px` | `40px` | `-0.5px` | `700` |
| `display-md-mobile` | Wix Madefor Display | `26px` | `32px` | `-0.25px` | `700` |
| `headline-lg` | Wix Madefor Display | `28px` | `34px` | `-0.25px` | `700` |
| `headline-lg-mobile` | Wix Madefor Display | `22px` | `28px` | `-0.2px` | `700` |
| `headline-md` | Wix Madefor Display | `22px` | `28px` | `-0.15px` | `600` |
| `title-lg` | Radio Canada Big | `18px` | `24px` | `0px` | `600` |
| `title-md` | Radio Canada Big | `16px` | `22px` | `0px` | `600` |
| `body-lg` | Radio Canada Big | `15px` | `22px` | `0px` | `400` |
| `body-md` | Radio Canada Big | `14px` | `20px` | `0.1px` | `400` |
| `label-lg` | Radio Canada Big | `13px` | `18px` | `0.2px` | `600` |
| `label-sm` | Radio Canada Big | `12px` | `16px` | `0.4px` | `600` |
| `mono-lg` | Source Code Pro | `16px` | `22px` | `0px` | `600` |
| `mono-md` | Source Code Pro | `13px` | `18px` | `0px` | `600` |
| `mono-sm` | Source Code Pro | `12px` | `16px` | `0.2px` | `600` |

### Voice & Formatting Conventions

- **Tone:** Concise, authoritative sports broadcast copy; active verbs on CTAs (`Lock Prediction`, `Ask AI`, `Open Match Centre`, `Sign In`).
- **Capitalization:** Sentence case for commentary, chat, and UI labels; uppercase only for team codes (`IND`, `AUS`), status pills (`LIVE`, `OPEN`, `LOCKED`), and compact telemetry labels (`CRR`, `RRR`, `TGT`).
- **Numeric Stability:** Always apply `tabular-nums` to scores, overs, run rates, ball chips, ranks, and points so live updates never cause horizontal layout jitter.

---

## 4. Layout, Spacing, Shapes, Elevation & Motion

### Spacing Tokens

| Token | Value |
|---|---|
| `gutter-xs` | `4px` |
| `gutter-sm` | `8px` |
| `gutter-md` | `12px` |
| `gutter-lg` | `16px` |
| `gutter-xl` | `24px` |
| `section` | `32px` |
| `page-margin` | `24px` |

### Border Radius Tokens

| Token | Value |
|---|---|
| `sm` | `6px` |
| `DEFAULT` | `10px` |
| `md` | `12px` |
| `lg` | `16px` |
| `xl` | `20px` |
| `full` | `9999px` |

### Elevation & Depth

- Rely on **tonal surface stepping** (`#060E20` → `#0B1326` → `#131B2E` → `#171F33` → `#222A3D` → `#2D3449`) and **1px hairline borders** (`border-outline-variant/40`, active `border-primary/40` or `ring-1 ring-primary/40`).
- Avoid heavy drop shadows and neon glow blobs.

### Motion

| Token | Duration | Delay | Timing Function |
|---|---|---|---|
| `state-change` | `120ms` | `0ms` | `ease-out` |
| `surface-enter` | `200ms` | `0ms` | `cubic-bezier(0.2, 0, 0, 1)` |
| `surface-exit` | `150ms` | `0ms` | `cubic-bezier(0.3, 0, 1, 1)` |

- Animate only `opacity`, `transform`, and color properties.
- Respect `prefers-reduced-motion: reduce`.
- Limit pulsing dot animation strictly to live connection badges.

### Navigation Shell

- **Desktop (`md+`, 1280×1024 reference):**
  - Persistent left sidebar: `w-60` (`240px`), `bg-surface-container-lowest border-r border-outline-variant/40`, `p-5`.
  - Brand mark: `w-9 h-9` emerald lightning square (`bg-primary-container text-on-primary-container`) + `KRiKBUZZ` / `LIVE`.
  - 5 primary nav items: `Dashboard`, `Live Match Centre`, `Predictions`, `Leaderboard`, `Fan Chat & AI`.
  - Active item styling: `bg-surface-container-high text-primary border border-primary/30` with `aria-current="page"`.
  - Bottom footer: signed-in user card (name, role badge if admin, sign-out) or sign-in CTA when signed out.
  - Main workspace: fluid `flex-1 min-w-0 p-page-margin max-w-6xl` (Stitch `DESIGN.md` permits up to `1440px` fluid workspace width).
- **Mobile (`< md`, 390px reference):**
  - Sticky top header (`bg-surface-container-lowest border-b border-outline-variant/40 px-4 py-3`).
  - Single-column scroll container (`px-4 py-5 pb-24`) to clear the bottom bar.
  - Fixed 5-column bottom navigation bar (`bg-surface-container-lowest border-t border-outline-variant/40 grid grid-cols-5`): `Home`, `Match`, `Predict`, `Ranks`, `Chat`.

---

## 5. Reusable Components

### Canonical Stitch Components (`components/*.html`)

1. **Badge (`components/badge.html`)**
   - `badge-status`: `LIVE` pill (`bg-primary-container text-on-primary-container rounded-full px-2.5 py-1` with leading dot, `role="status"`).
   - `badge-numeric`: Compact ball/run counter (`min-w-[28px] h-7 px-2 rounded-sm bg-surface-container-highest text-on-surface font-mono text-mono-sm tabular-nums`).
   - `badge-error`: Wicket/error badge (`bg-error-container text-on-error-container`).
   - `badge-dot`: Minimal live-sync dot (`w-2.5 h-2.5 rounded-full bg-primary`, `aria-label`).
2. **Button (`components/button.html`)**
   - `button-primary`: `bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container active:scale-[0.99]`.
   - `button-secondary`: `bg-surface-container-high text-on-surface border border-outline-variant hover:bg-surface-container-highest`.
   - `button-primary-disabled`: `bg-surface-container-highest text-outline cursor-not-allowed opacity-60`.
   - `button-icon`: `w-10 h-10` square icon trigger (e.g., chat send button) with explicit `aria-label`.
   - `button-with-icon`: Primary button paired with a leading `18px` Material Symbol.
3. **Card (`components/card.html`)**
   - `card-elevated`: `bg-surface-container rounded-md border border-outline-variant/40 p-5`.
   - `card-action`: `bg-surface-container-high rounded-md border border-outline-variant/50 p-5` with hairline-separated action footer.
   - `card-interactive`: Full-surface link/card with `hover:border-primary/60 hover:bg-surface-container-high` and `focus-visible:ring-2 focus-visible:ring-primary`.
   - `card-interactive-2`: Selectable prediction bucket tile (`border-primary/50` when selected).
4. **Input Field (`components/input-field.html`)**
   - `input-field-text`: Labelled input on `bg-surface-container-lowest border border-outline-variant`, `focus:border-primary focus:ring-1 focus:ring-primary`, with optional `aria-describedby` hint.
   - `input-field-icon`: Search/filter input with leading `search` icon (`pl-10`).
5. **Tabs (`components/tabs.html`)**
   - `tabs-horizontal`: Underline tablist (`border-b border-outline-variant/40`), active tab `border-b-2 border-primary text-primary`, full ARIA `tablist`/`tab`/`tabpanel` and roving `tabIndex`.
   - `tabs-with-icon`: Segmented icon-paired toggle (`bg-surface-container-lowest border border-outline-variant/40 p-1 rounded`), active item `bg-surface-container-high text-primary`.

### Additional Required Product Components (Built with Same Tokens)

Stitch does not include standalone mockups for auth or error/loading states; these will be built strictly from the tokens above to satisfy `BRIEF.md`:

- **Auth Modal / Panel:** Sign Up, Log In, and Log Out flows (`POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me`) with inline validation errors (`text-error`) and accessible labels.
- **Realtime Connection Banner:** Accurate WebSocket status chip (`LIVE`, `REPLAYING`, `RECONNECTING…`, `OFFLINE`) with latest `seq` and manual retry action.
- **Loading Skeletons, Empty States & Error Banners:** Consistent `surface-container` shimmer skeletons, clear empty-state copy, and recoverable error panels with retry buttons (`BRIEF.md` M7).
- **Admin Simulate Trigger:** Shown exclusively when `user?.role === 'admin'`, calling `POST /api/matches/:id/simulate` (handles `403` / `409` lease-not-held cleanly).

---

## 6. Screen-by-Screen Review & Backend API Mapping

| Product Area | Stitch Screens | Key Backend Endpoints & Realtime Events | Backend Status |
|---|---|---|---|
| **Dashboard** | `Dashboard.html` / `DashboardMobile.html` | `GET /api/matches`, `GET /api/auth/me`, WS `/ws?matchId=demo&since=<seq>` (`score`, `ball`, `resync`) | **Implemented (M1–M2)** |
| **Live Match Centre** | `LiveMatchCentre.html` / `LiveMatchCentreMobile.html` | `GET /api/matches`, `GET /api/matches/:id/balls?since=<seq>`, WS `/ws?matchId=:id&since=<seq>` (`resync`, `ball`, `score`, `commentary`), `POST /api/matches/:id/simulate` (admin only) | **Implemented (M1–M2)**; async Gemini commentary generation in **M6** |
| **Predictions** | `Predictions.html` / `PredictionsMobile.html` | `POST /api/matches/:id/predictions` `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`), plus user prediction history/status endpoint, WS `ball`/`score` to detect over window & lock state | **Upcoming (M4)** (Mongoose `Prediction` model exists) |
| **Leaderboard** | `Leaderboard.html` / `LeaderboardMobile.html` | `GET /api/matches/:id/leaderboard` (`rank, name, points, correct, total`), WS `type: "leaderboard"` broadcast after scoring | **Upcoming (M4)** (WS message type already defined in `hub.ts`) |
| **Fan Chat** | `FanChatAskMatch.html` (left) / `FanChatAskMatchMobile.html` (bottom) | `GET /api/matches/:id/chat`, `POST /api/matches/:id/chat` `{ text }` (401 auth, 422 moderation block, 429 rate limit 5/10s, 503 moderation unavailable), WS `type: "chat"` | **Upcoming (M5)** (`ChatMessage` model & WS type already exist) |
| **Ask the Match AI** | `FanChatAskMatch.html` (right) / `FanChatAskMatchMobile.html` (top) | `POST /api/matches/:id/ask` `{ question }` → `{ answer }` (grounded strictly in stored current-cycle data; refuses unanswerable questions; rate-limited) | **Upcoming (M6)** |

### Existing Server Serving Behavior

- `server/src/app.ts` already serves `client/dist` (`DEFAULT_CLIENT_DIST_DIR`) with SPA fallback for any non-`/api`, non-`/ws` route.
- All REST and WS calls stay same-origin (no CORS needed in production).

---

## 7. Placeholder Data Audit & Zero-Fake-Data Policy

Every Stitch HTML file contains static mock values for layout demonstration. **None of the items below may ever appear in production code or fallback UI.**

| Category | Placeholder Content Found in Stitch | Required Production Replacement |
|---|---|---|
| **User profile & footer** | `Aarav Mehta` (`AM`), `#14 · 2,480 pts`, `(+3)`, `72% acc · 4W streak` | Authenticated `user` from `GET /api/auth/me` (or signed-out "Sign In" CTA). Show rank/points only from real leaderboard data. |
| **Featured match & players** | `Australia Tour of India · 3rd T20I`, `MCG · MELBOURNE`, `IND 184/4 (17.4 / 20 ov)`, `AUS 211/5 (20.0 ov)`, `TARGET 212`, `Need 28 runs in 14 balls`, `CRR 10.42`, `RRR 12.00`, `Suryakumar Yadav* 68 (34)`, `Hardik Pandya 29 (14)`, `Pat Cummins (c) 3.4-0-38-2`, `Partnership: 47* off 22 balls`, hardcoded Over 17/18 ball chips & commentary text | Live `Match` document from `GET /api/matches` + `/ws` (`demo` seeded as `India vs Australia — Live Demo T20` with live `innings1`, `innings2`, `striker`, `nonStriker`, `bowler`, `batterStats`, `bowlerStats`, `target`, `currentOverRuns`, `legalBallsInOver`) and real `Ball[]` from `/api/matches/:id/balls` + `/ws`. |
| **Extra matches & schedules** | `3 LIVE`, `ENG vs SA (2nd ODI, Lord's)`, `MI vs CSK (Qualifier 1, Wankhede)`, upcoming `NZ vs PAK`, `RCB vs KKR`, `WI vs SL` | Render **only** matches returned by `GET /api/matches`. Omit or show an honest empty state for "More Live Matches" / "Upcoming" when only `demo` exists. |
| **Fabricated telemetry & counts** | `LIVE · 142ms SYNC`, `Win Probability: IND 64% / AUS 36%` (`LIVE MODEL`), `EXP OVER 19: 11.4 RUNS`, `18,420 active predictors`, `12,480 fans in room` / `12.4K ONLINE`, `MCG ROOM` | **Remove entirely.** Show real WS connection state + latest `seq`; replace Win Probability panel with real batting/bowling mini-scorecard derived from `match.batterStats` / `match.bowlerStats` and current over runs. Never invent latency, viewer counts, or win probability. |
| **Prediction odds, stakes & timer** | Multipliers (`3.2x`, `2.1x`, `2.6x`), `50 pts stake`, `+160 / +105 / +130 pts`, fake `00:18` countdown timer, fake settled Over 16/17 rows | Replace with `BRIEF.md` M4 rules: **+10 pts exact bucket, +3 pts adjacent bucket, 0 pts otherwise** (no stakes/odds). Show real over-window status (`OPEN FOR OVER N` vs `LOCKED` once any ball in that over is bowled) and real user prediction history. |
| **Leaderboard mock users & streak** | `Vikram Rao`, `Ananya Sharma`, `Rohan Kulkarni`, `Kabir Nair`, `Meera Iyer`, `Devansh Patel`, `STREAK` column (`5W`, `3W`, …), `UPDATED AFTER OVER 17` | Real M4 API data (`rank`, `name`, `points`, `correct`, `total` → computed accuracy or `—` if `total === 0`). Omit `STREAK` unless added to the backend contract. Show honest empty state when no predictions are scored yet. |
| **Fan chat mock messages & flairs** | `VikramR`, `JackoMelb`, `AnanyaS`, `IND`/`AUS` team flairs | Real `ChatMessage` rows (`userName`, `text`, `createdAt`) with empty state when empty; omit unsupported team flairs. |
| **Ask the Match AI mock Q&A & chips** | Pre-filled `Suryakumar vs Starc... 188.4 since 2023`, `WIN PROB: IND 64%`, `EXP OVER 19: 11.4 RUNS`, unanswerable chips (`Win probability?`, `MCG par score?`, `Who bowls Over 20?`) | Start with empty state explaining answers come strictly from stored current-cycle match data. Provide only grounded quick-prompt chips matching `BLUEPRINT.md` §7 (top scorer, current score, wickets, run rate, last over summary, boundaries). |

---

## 8. Accessibility & Quality Baseline (`BRIEF.md` M7)

- **Landmarks:** Semantic `<aside>`, `<nav aria-label="...">`, `<main>`, `<header>`, `<section>`, `<article>`.
- **Current Route:** `aria-current="page"` on active sidebar and bottom-nav items.
- **Tabs & Radios:** Full `role="tablist"` / `role="tab"` / `role="tabpanel"` with roving `tabIndex` and Left/Right arrow-key support; `role="radiogroup"` / `role="radio"` on the 3 prediction buckets (`0-5`, `6-10`, `11+`).
- **Live Announcements:** `role="status"` / `aria-live="polite"` for live connection status and score changes without spamming screen readers.
- **Focus Visibility:** `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary` on every interactive element.
- **States:** Every view and async action explicitly implements `loading`, `empty`, `error`, and (for realtime views) `reconnecting` / `resyncing` states.
- **Contrast:** Maintain Stitch's high-contrast surface/foreground pairings (`#DAE2FD` on `#0B1326`/`#171F33`, `#003824` on `#4EDEA3`, `#002113` on `#10B981`, `#FFDAD7` on `#930013`).
