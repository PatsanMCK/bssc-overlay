<script lang="ts">
	import { browser } from '$app/environment';

	const origin = $derived(browser ? window.location.origin : 'http://localhost:5173');
</script>

<main class="hub">
	<div class="hub-card">
		<div class="hub-head">
			<div class="mark-box">
				<img src="/saba-mark-black.png" alt="BSSC Logo" />
			</div>
			<div>
				<h1 class="display">Beat Saber Saba Cup</h1>
				<p class="sub">BSSC Broadcast Overlay System (1920×1080)</p>
			</div>
		</div>

		<div class="hub-links">
			<a class="hub-btn primary" href="/control" data-sveltekit-reload>
				<span class="btn-title display">Control Desk</span>
				<span class="btn-desc">Switch scenes, run picks/bans/protects, preview videos & push map results</span>
			</a>

			<a class="hub-btn" href="/overlay">
				<span class="btn-title display">OBS Overlay</span>
				<span class="btn-desc">Add <code class="tabular">{origin}/overlay</code> as a 1920×1080 Browser Source in OBS</span>
			</a>
		</div>

		<div class="hub-notes">
			<div class="note-row">
				<span class="note-k">Scenes</span>
				<span class="note-v">Waiting / Map Pool (Picks, Bans, Protects) / Map Preview / Gameplay / Map End / Match End / Casters</span>
			</div>
			<div class="note-row">
				<span class="note-k">Local Previews</span>
				<span class="note-v">Drop <code>.mp4</code> files into <code>static/previews/</code> named by BeatSaver key (e.g. <code>4dc1c.mp4</code>) or hash. Missing videos render pure black.</span>
			</div>
		</div>
	</div>
</main>

<style>
	.hub {
		min-height: 100vh;
		background: var(--bg-ground);
		color: var(--ink-primary);
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 32px;
	}

	.hub-card {
		width: 100%;
		max-width: 780px;
		border: 2px solid var(--line-strong);
		background: var(--bg-ground);
		padding: 40px;
		display: flex;
		flex-direction: column;
		gap: 32px;
	}

	.hub-head {
		display: flex;
		align-items: center;
		gap: 24px;
		padding-bottom: 28px;
		border-bottom: 1.5px solid var(--line-mid);
	}

	.mark-box {
		width: 76px;
		height: 76px;
		background: var(--bg-invert);
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}

	.mark-box img {
		width: 54px;
		height: auto;
	}

	h1 {
		font-size: 28px;
		font-weight: 900;
		line-height: 1.15;
	}

	.sub {
		margin-top: 6px;
		font-size: 15px;
		color: var(--ink-secondary);
	}

	.hub-links {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 18px;
	}

	.hub-btn {
		text-decoration: none;
		color: var(--ink-primary);
		border: 2px solid var(--line-bold);
		padding: 24px;
		display: flex;
		flex-direction: column;
		gap: 10px;
		background: var(--bg-ground);
		transition:
			background 180ms ease,
			color 180ms ease,
			border-color 180ms ease;
	}

	.hub-btn:hover {
		border-color: var(--line-strong);
		background: var(--bg-elevated);
	}

	.hub-btn:focus-visible {
		outline: 2px solid var(--line-strong);
		outline-offset: 3px;
	}

	.hub-btn.primary {
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		border-color: var(--line-strong);
	}

	.hub-btn.primary:hover {
		background: #e6e6e6;
	}

	.btn-title {
		font-size: 20px;
		font-weight: 900;
	}

	.btn-desc {
		font-size: 14px;
		line-height: 1.45;
		opacity: 0.78;
	}

	.hub-notes {
		border-top: 1px solid var(--line-subtle);
		padding-top: 22px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.note-row {
		display: grid;
		grid-template-columns: 140px 1fr;
		gap: 16px;
		font-size: 14px;
		line-height: 1.5;
	}

	.note-k {
		color: var(--ink-muted);
		font-weight: 600;
	}

	.note-v {
		color: var(--ink-secondary);
	}

	code {
		background: rgba(255, 255, 255, 0.12);
		padding: 1px 6px;
		color: #ffffff;
	}
</style>
