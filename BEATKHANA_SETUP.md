# BeatKhana! + TournamentAssistant Setup Guide (BSSC Overlay)

BeatKhana! removed the old Discord implicit token exchange (`requestAuthToken`, HTTP 410) and now supports two official authentication methods right inside **`beatkhana.com/developers`**:

- **Option A (Fastest — Recommended for local PC / single producer):** Personal **BeatKhana! API Key (`bk_...`)** — 30 seconds, zero OAuth app needed!
- **Option B (Multi-coordinator / OAuth login):** Native **BeatKhana! OAuth 2.0 Application (with S256 PKCE)**.

All credentials you enter in **`/control` → BeatKhana!** are saved permanently to **`beatkhana.config.json`** (gitignored) + `localStorage` when you click **Save Credentials**.

---

## Step 1 — Find Your BeatKhana! Tournament & Overlay IDs

1. Open your tournament on [beatkhana.com](https://beatkhana.com) and note the **Slug** from the URL (`beatkhana.com/tournament/<SLUG>`).
2. In tournament settings → **Overlays**, create/open an Overlay and copy its **`<OVERLAY_GUID>`** from `beatkhana.com/overlay/manage/<SLUG>/<OVERLAY_GUID>`.
3. Link your **TournamentAssistant (TA)** server in that BeatKhana! overlay's settings so live gameplay scores connect automatically.

---

## Step 2 — Authenticate (Pick Option A or Option B)

### Option A — BeatKhana! API Key (`bk_...`, Fastest)

1. Go to [beatkhana.com/developers](https://beatkhana.com/developers) → **API Keys**.
2. Create a new key with scopes:
   - `ws:read`
   - `rest:read`
   - `tournamentassistant`
3. Copy the generated `bk_...` key.
4. Open `http://localhost:5173/control` → **BeatKhana!** tab, paste it into **BeatKhana! API Key**, enter your **Tournament Slug**, and click **Auto-Find GUID & Upcoming Matches**.
5. Either paste your **Overlay GUID** (follows whichever match your coordinator assigns to that overlay) **OR** paste a **Direct Match GUID** / click **Follow Live** on any match in the upcoming list.
6. Click **Save Credentials** → **Enable BeatKhana! Live Mode** (live TA scores flow directly from BeatKhana!'s server via `match:realtime` + `match:ta`, with zero separate TA login required).

### Option B — BeatKhana! Native OAuth 2.0 (PKCE)

1. Go to [beatkhana.com/developers](https://beatkhana.com/developers) → **Applications** → create an app (alphanumeric name, e.g. `BSSCOverlay`).
2. Requested scopes: `ws:read`, `rest:read`, `tournamentassistant`.
3. Add Redirect URI(s) (BeatKhana! allows `http://localhost` / `http://127.0.0.1`):
   - `http://localhost:5173/control` *(for `npm run dev`)*
   - `http://localhost:3000/control` *(for `npm start`)*
   - *(Optional VPS)* `https://overlay.yourdomain.com/control`
4. Paste the **BeatKhana! OAuth Client ID** (and **Client Secret** only if you created a confidential app; leave blank for public PKCE apps) into `/control` → **BeatKhana!**.
5. Click **Save Credentials** → **Sign in with BeatKhana! (OAuth)** → approve → your access token and refresh token are saved automatically to `beatkhana.config.json`.

---

## Step 3 — OBS Setup (Local PC)

1. Add a **Browser Source** in OBS:
   - **URL:** `http://localhost:5173/overlay` *(or `http://localhost:3000/overlay` in production)*
   - **Width:** `1920`, **Height:** `1080`
   - Check **"Control audio via OBS"** to mix ChroViewer replay audio and local `.mp4` map previews.

---

## Optional — Hosting on Your VPS + Domain Later

1. Copy the repo to your VPS and run:
   ```bash
   npm install
   npm run build
   PORT=3000 node server.js
   ```
2. Point your domain's `A` record (`overlay.yourdomain.com`) to your VPS IP and put **Caddy** in front for automatic HTTPS + WebSockets:
   ```caddy
   overlay.yourdomain.com {
       reverse_proxy localhost:3000
   }
   ```
3. Add `https://overlay.yourdomain.com/control` to your BeatKhana! OAuth app Redirect URIs (or simply use a `bk_...` API Key!).
