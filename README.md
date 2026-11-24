# BSSC Overlay — Beat Saber Saba Cup

Broadcast overlay (`1920×1080`) and live operator control desk for **Beat Saber Saba Cup (BSSC)**, built with **SvelteKit 5 + TypeScript + WebSocket sync**.

## Quick Start

```bash
npm install
npm run dev
```

- **OBS Browser Source (`1920×1080`):** `http://localhost:5173/overlay`
- **Operator Control Desk:** `http://localhost:5173/control`
- **Direct Scene Preview (optional):** `http://localhost:5173/overlay?scene=waiting` (`waiting` | `picksbans` | `preview` | `gameplay` | `mapend`)

Production build:

```bash
npm run build
npm start        # runs on http://localhost:3000 (or PORT=xxxx)
```

## Included Scenes & Features

1. **Waiting for Match (`waiting`)** — PatsanMCK vs Frepol pre-loaded with ScoreSaber stats/avatars (with automatic BeatLeader fallback and manual PFP URL/file upload), countdown timer, and map pool cover strip.
2. **Map Pool Picks, Bans & Protects (`picksbans`)** — Pre-loaded with `BSSC_QUALIFIERS.bplist` enriched via BeatSaver metadata (`!bsr` key, BPM, NJS, NPS, duration, cover art). Driven by **Selectable Match Flows** (default `Bo5 · 7 Maps`: `P1 Protect → P2 Protect → P1 Ban → P2 Ban → P2 Pick → P1 Pick → P2 Pick → P1 Pick → TB`, plus `Bo5 · 5 Maps`, `Bo3 · 5 Maps`, `Bo7 · 9/11 Maps`, Flip Start Order, Auto-Tiebreaker, Undo Step, and a Custom Step Builder), with a live bottom flow timeline bar on stream and `.bplist` upload in `/control`.
3. **Map Preview (`preview`)** — Auto-matches local `.mp4` files inside `static/previews/` by BeatSaver key (e.g. `51eb8.mp4`, `4dc1c.mp4`), SHA-1 map hash, or manual selection in `/control`. After **20 seconds** (configurable), the playing video smoothly blurs out and reveals a split showcase with the **Map on the left** and **Player vs Player on the right**. **Renders a pure black screen (`#000000`) when no matching `.mp4` exists.**
4. **Map Gameplay (`gameplay`)** — Clean dual 16:9 POV placeholder layout with top match header and active map bar, ready for future live POV / TournamentAssistant hookup.
5. **Map End (`mapend`)** — Single-map result screen with animated accuracy & score count-up, accuracy/score margin column, Full Combo badge, Map Winner stamp, updated series score pips, and bottom Series Log strip.
6. **Match End (`matchend`)** — Full Match Overview screen with Match Winner hero banner, final series score plate, map-by-map breakdown table (accuracies, scores, misses, FC & WIN badges), and series aggregate summary bar (avg accuracy, total misses, FCs).
7. **Scene Transitions** — Built-in **Saba Stinger** (split monochrome blades + centered frog emblem), **Shutter Wipe**, and **Instant Cut**, controllable via `/control` or `Alt+1`..`Alt+6`.

## Local Map Preview Naming

Drop `.mp4` files into `static/previews/`. Auto-matching checks:

- `51eb8.mp4` — DOESN'T MATTER
- `4dc1c.mp4` — Kobayashi Maru (My Very Own)
- `4edb9.mp4` — Looping the Rooms
- `386bc.mp4` — Oborozuki
- `44b25.mp4` — Duallel Spirit

Or pick any `.mp4` manually from `/control` → **Map Preview (.mp4)**.

## BeatKhana! & Replay Compositor Integration

This overlay integrates directly with the **BeatKhana! 2026 Realtime API** and **ChroViewer Multiview Replay Compositor**:

1. **Auth & Tournament REST API**: Personal API Key (`bk_...`) or BeatKhana! native OAuth 2.0 + S256 PKCE, with credentials persisted locally in gitignored `beatkhana.config.json`.
2. **BeatKhana! Socket.IO + MsgPack (`@msgpack/msgpack`)**: Authenticates via `authenticate`, loads live match/pool/draft state via `getTournamentOverlay` / `match:subscribe`, and listens to `tournamentOverlayUpdate:match`, `match:update`, `match:realtime`, and `match:ta`.
3. **Synchronized Replay Gameplay (`ReplayCompositor.svelte`)**:
   - **Dual-POV Replay Rendering**: Embeds ChroViewer Multiview (`https://chroviewer.artemis.shyyluna.dev`) across two synchronized 16:9 tiles (`906×510` each) matched by each player's numeric Steam / ScoreSaber / BeatLeader platform IDs.
   - **Frame-Synced Telemetry**: Feeds BeatKhana! live scores into ChroViewer and reads frame-synchronized `onscores` / `onstate` back into the BSSC accuracy HUD, combo/miss chips, and tug-of-war bar.
   - **Live Controls**: Configure Sync Mode (`slow` / `wait-for-all`), Saber Model, Lighting Mode, Master & Hitsound Volume, In-Game UI toggle, and Platform visibility live from `/control` → **BeatKhana!**.
