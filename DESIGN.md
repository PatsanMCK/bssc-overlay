---
name: bssc-broadcast-overlay
description: Beat Saber Saba Cup (BSSC) 1920x1080 broadcast overlay and live operator control desk design contract.
---

# BSSC Broadcast Overlay Design System

## Core Aesthetic & Geometry
- **Monochrome Broadcast Architecture:** Pure black (`#000000`) and deep charcoal (`#0d0d0d`, `#141414`) plates with high-contrast white (`#ffffff`) typography and crisp geometric borders (`0px`–`2px` radius).
- **Stage Geometry (Fixed):** `1920x1080` canvas; dual-POV stage locked at `STAGE_WIDTH = 1840`, `STAGE_HEIGHT = 510`, `TILE_WIDTH = 906`, `TILE_HEIGHT = 510`, `TILE_GAP = 28`, with each ChroViewer live replay rendered natively at `1920x1080` (`renderScale: 1`) and scaled into its frame.
- **Semantic Accents (Badges & Player Edges Only):**
  - P1: `#c82838`
  - P2: `#2864c8`
  - Pick: `#157a54` (WCAG AA `>= 4.5:1` with `#ffffff` text)
  - Ban: `#b83232`
  - Protect: `#c9972e` (with `#f2cf7e` ink on dark surfaces)

## Design Tokens (`src/app.css`)
- **Surfaces:** `--bg-ground` (`#000000`), `--bg-plate` (`#0d0d0d`), `--bg-elevated` (`#141414`), `--bg-invert` (`#ffffff`)
- **Ink (WCAG AA >= 4.5:1 on `#0d0d0d` & `#141414`):** `--ink-primary` (`#ffffff`), `--ink-secondary` (`#b8b8b8`), `--ink-muted` (`#8c8c8c`), `--ink-on-invert` (`#000000`), `--ink-protect` (`#f2cf7e`), `--ink-danger` (`#f08e8e`)
- **Lines:** `--line-strong` (`#ffffff`), `--line-bold` (`rgba(255, 255, 255, 0.45)`), `--line-mid` (`rgba(255, 255, 255, 0.28)`), `--line-subtle` (`rgba(255, 255, 255, 0.14)`)
- **Typography:** `--font-display` (`Outfit` Black 900, fallback `Onest`), `--font-body` (`Onest`)
- **Motion:** `--ease-snap` (`cubic-bezier(0.16, 1, 0.3, 1)`), `--ease-slam` (`cubic-bezier(0.22, 1, 0.36, 1)`), plus full `prefers-reduced-motion: reduce` support.
