---
name: bssc-broadcast-overlay
description: Beat Saber Saba Cup (BSSC) 1920x1080 broadcast overlay and live operator control desk design contract.
---

# BSSC Broadcast Overlay Design System

## Core Aesthetic & Geometry
- **Monochrome Broadcast Architecture:** Pure black (`#000000`) and deep charcoal (`#0d0d0d`, `#141414`) plates with high-contrast white (`#ffffff`) typography and crisp geometric borders (`0px`–`2px` radius).
- **Stage Geometry (Fixed):** `1920x1080` canvas; dual-POV stage locked at `STAGE_WIDTH = 1896`, `STAGE_HEIGHT = 720`, `TILE_WIDTH = 940`, `TILE_HEIGHT = 720`, `TILE_GAP = 16`, with each ChroViewer live replay rendered natively at `1410x1080` (`renderScale: 1`) and uniformly scaled by `2/3` into its frame.
- **Semantic Accents (Badges & Player Edges Only):**
  - P1: `#c82838`
  - P2: `#2864c8`
  - Pick: `#157a54` (WCAG AA `>= 4.5:1` with `#ffffff` text)
  - Ban: `#b83232`
  - Protect: `#c9972e` (with `#f2cf7e` ink on dark surfaces)

## Design Tokens (`src/app.css`)
- **Surfaces (Strict Contract):** `--bg-ground` (`#000000`), `--bg-plate` (`#0d0d0d`), `--bg-elevated` (`#141414`), `--bg-invert` (`#ffffff`). Do not introduce ad-hoc dark gray surface hexes (`#050505`, `#080808`, `#0b0b0b`, `#111111`, etc.).
- **Ink (WCAG AA >= 4.5:1 on `#0d0d0d` & `#141414`):** `--ink-primary` (`#ffffff`), `--ink-secondary` (`#b8b8b8`), `--ink-muted` (`#8c8c8c`), `--ink-on-invert` (`#000000`), `--ink-protect` (`#f2cf7e`), `--ink-danger` (`#f08e8e`), `--ink-p1` (`#e66b77`), `--ink-p2` (`#6b9ee6`). Never dim whole text containers via low `opacity` below WCAG AA (`4.5:1`); step down borders, edge bars, and text ink tokens instead.
- **Lines:** `--line-strong` (`#ffffff`), `--line-bold` (`rgba(255, 255, 255, 0.45)`), `--line-mid` (`rgba(255, 255, 255, 0.28)`), `--line-subtle` (`rgba(255, 255, 255, 0.14)`)
- **Typography:** `--font-display` (`Unbounded`, loaded weights `500`, `700`, `900`), `--font-body` (`Onest`, loaded weights `400`, `500`, `600`, `700`, `800`). Use only loaded font weights to avoid synthetic bolding.
- **Motion:** `--ease-snap` (`cubic-bezier(0.16, 1, 0.3, 1)`), `--ease-slam` (`cubic-bezier(0.22, 1, 0.36, 1)`), plus full `prefers-reduced-motion: reduce` support (ensuring timed announcements remain visible at `opacity: 1`).
- **Winter Edition (`data-theme="winter"`):** Toggleable glacial monochrome token set (`#05090f` / `#0b121c` / `#121c2a` / `#f0f7ff`, `--winter-ice: #9cd6ff` pale enough not to collide with P2 `#2864c8`), keeping all semantic accents intact and disabling geometric snowfall on `gameplay` and `preview` scenes.

## Grammar, Layering & Operator Rules
- **Badge Grammar:** Difficulty = inverted white (`--bg-invert` bg / `--ink-on-invert` ink); Modifier = outlined white (`--bg-ground` bg / `1.5px solid --line-strong`); BeatSaver key = muted outline (`rgba(255, 255, 255, 0.45)`).
- **Shadow Grammar:** Hard `0px`-blur offset shadows (`6px 6px 0` / `14px 14px 0`) for floating/active plates; avoid soft diffused drop shadows on overlay modals.
- **Casing Rule:** Title Case / Sentence case for titles, labels, and badges; ALL-CAPS reserved for short stamps (`VS`, `FC`, `TB`, `WIN`, `BSSC`, `BPM`, `NPS`, `LEN`).
- **Z-Index Stack:** Scene chrome (`1–20`) < `BreakTimeoutOverlay` (`40`) < `SpotifyCorner` (`45`, intentionally stays undimmed above break curtains) < Event Modals (`SideSelect` / `PicksBans` announce: `60`, `ReplayCall`: `62`) < `SceneTransition` (`999`).
- **Spotify Corner Exception:** Dynamic album-art extracted accent color (`extractCoverAccentColor`) and Spotify `#1db954` mark are intentional and preserved.
- **Control Desk (`dashboard`):** `:focus-visible` on every interactive element, distinct `.active-toggle` vs `.primary` buttons, max 2 levels of bordered containment.
