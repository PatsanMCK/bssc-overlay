# BSSC — Beat Saber Saba Cup Overlay Design System

## 1. Visual Direction
Stark Swiss esports broadcast derived directly from `New Project.png` (minimalist white frog mark on pure `#000000`) and `BSSC_QUALIFIERS.bplist` (bold extended outlined geometric display type).

- **Ground & Contrast:** True `#000000` broadcast ground and `#FFFFFF` inverted plates. No slate/navy dark mode, no background gradients, no glassmorphic blur blobs, no decorative glow orbs.
- **Hierarchy:** Sharp 1px–3px architectural rules, solid black/white inversions, oversized hollow stroked display numerals/monograms, and clean typographic scale jumps.
- **Minimal Semantic Accents (Badges & Side Edges Only):**
  - `--accent-p1`: `#C82838` (Player 1 / Left Saber crimson)
  - `--accent-p2`: `#2864C8` (Player 2 / Right Saber cobalt)
  - `--accent-pick`: `#1F8A65` (Map Pick emerald-teal)
  - `--accent-ban`: `#B83232` (Map Ban muted crimson + monochrome diagonal hatch)
  - `--accent-protect`: `#C9972E` (Map Protect warm gold shield)

## 2. Typography
- **Display (`--font-display`):** `Unbounded` (500, 700, 900) — wide geometric broadcast face echoing the tournament's `QUALIFIERS` cover art; native Latin + Cyrillic support.
- **Body & Telemetry (`--font-body`):** `Golos Text` (400, 500, 600, 700) — crisp grotesque with `font-variant-numeric: tabular-nums` for scores, accuracies, countdowns, and control desk controls.

## 3. Canvas & Motion
- **Native Resolution:** Fixed `1920x1080` broadcast stage that scales uniformly in preview browsers while rendering 1:1 in OBS Browser Source.
- **Transitions:** Saba Stinger (split monochrome shutters + centered scaling/inverting frog mark swap at midpoint), Shutter Wipe, or Instant Cut.
- **Reduced Motion:** Honors `prefers-reduced-motion: reduce`.
