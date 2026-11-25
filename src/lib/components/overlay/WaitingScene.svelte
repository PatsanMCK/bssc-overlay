<script lang="ts">
	import { onMount } from 'svelte';
	import type { OverlayState } from '$lib/types';

	let { state: overlay }: { state: OverlayState } = $props();

	let nowMs = $state(Date.now());

	onMount(() => {
		const timer = setInterval(() => {
			nowMs = Date.now();
		}, 250);
		return () => clearInterval(timer);
	});

	const effectiveSeconds = $derived.by(() => {
		const cd = overlay.waiting.countdown;
		if (!cd.running || !cd.startedAtMs) {
			return Math.max(0, Math.floor(cd.remainingSeconds));
		}
		const elapsed = Math.floor((nowMs - cd.startedAtMs) / 1000);
		return Math.max(0, Math.floor(cd.remainingSeconds - elapsed));
	});

	const formattedCountdown = $derived.by(() => {
		const total = effectiveSeconds;
		const h = Math.floor(total / 3600);
		const m = Math.floor((total % 3600) / 60);
		const s = total % 60;
		const pad = (n: number) => String(n).padStart(2, '0');
		return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
	});
</script>

<section class="waiting-scene">
	<!-- Subtle geometric crosshair frame -->
	<div class="grid-frame" aria-hidden="true">
		<div class="v-seam"></div>
	</div>

	<!-- Top Broadcast Band -->
	<header class="top-bar anim-in" style="--d: 0ms">
		<div class="brand-lockup">
			<div class="logo-box">
				<img src="/saba-mark-black.png" alt="BSSC Logo" />
			</div>
			<div class="brand-text">
				<span class="brand-full display">{overlay.tournamentName}</span>
			</div>
		</div>

		<div class="round-pill">
			<span class="round-label display">{overlay.roundName}</span>
			<span class="round-bo display tabular">Bo{overlay.bestOf}</span>
		</div>
	</header>

	<!-- Main Head-to-Head Stage -->
	<main class="matchup-stage">
		<!-- Oversized outlined VS anchor behind the split -->
		<div class="vs-backdrop display stroke-text-white anim-vs" aria-hidden="true">VS</div>

		<!-- Player 1 Column -->
		<article class="player-panel p1 anim-left" style="--d: 100ms">
			<div class="side-tag p1-tag">
				<span class="side-dot p1-dot"></span>
				<span>Seed #{overlay.p1.seed}</span>
				<span class="country-chip">{overlay.p1.country}</span>
			</div>

			<div class="portrait-wrap p1-portrait">
				<img src={overlay.p1.avatarUrl} alt={overlay.p1.name} />
				<div class="portrait-corner"></div>
			</div>

			<h1 class="player-title display">{overlay.p1.name}</h1>

			<div class="metrics-row tabular">
				<div class="metric">
					<span class="metric-val display">#{overlay.p1.globalRank}</span>
					<span class="metric-name">Global Rank</span>
				</div>
				<div class="metric">
					<span class="metric-val display">#{overlay.p1.countryRank}</span>
					<span class="metric-name">{overlay.p1.country} Rank</span>
				</div>
				<div class="metric">
					<span class="metric-val display">{Math.round(overlay.p1.pp).toLocaleString()}</span>
					<span class="metric-name">
						{overlay.p1.source === 'beatleader' ? 'BeatLeader PP' : 'ScoreSaber PP'}
					</span>
				</div>
			</div>
		</article>

		<!-- Center VS Seal -->
		<div class="center-seal anim-in" style="--d: 180ms">
			<div class="seal-card">
				<span class="seal-heading">{overlay.waiting.headline}</span>
				<div class="seal-vs display">VS</div>
				<img src="/saba-mark-black.png" alt="" class="seal-frog" />
			</div>
		</div>

		<!-- Player 2 Column -->
		<article class="player-panel p2 anim-right" style="--d: 100ms">
			<div class="side-tag p2-tag right">
				<span class="country-chip">{overlay.p2.country}</span>
				<span>Seed #{overlay.p2.seed}</span>
				<span class="side-dot p2-dot"></span>
			</div>

			<div class="portrait-wrap p2-portrait">
				<img src={overlay.p2.avatarUrl} alt={overlay.p2.name} />
				<div class="portrait-corner right"></div>
			</div>

			<h1 class="player-title display right">{overlay.p2.name}</h1>

			<div class="metrics-row tabular right">
				<div class="metric right">
					<span class="metric-val display">{Math.round(overlay.p2.pp).toLocaleString()}</span>
					<span class="metric-name">
						{overlay.p2.source === 'beatleader' ? 'BeatLeader PP' : 'ScoreSaber PP'}
					</span>
				</div>
				<div class="metric right">
					<span class="metric-val display">#{overlay.p2.countryRank}</span>
					<span class="metric-name">{overlay.p2.country} Rank</span>
				</div>
				<div class="metric right">
					<span class="metric-val display">#{overlay.p2.globalRank}</span>
					<span class="metric-name">Global Rank</span>
				</div>
			</div>
		</article>
	</main>

	<!-- Bottom Countdown & Status Bar -->
	<footer class="bottom-dock anim-up" style="--d: 220ms">
		<div class="countdown-zone">
			<div class="countdown-meta">
				<span class="live-square" class:running={overlay.waiting.countdown.running}></span>
				<span class="countdown-label">{overlay.waiting.countdown.label}</span>
			</div>
			<div class="countdown-digits display tabular">{formattedCountdown}</div>
		</div>

		<div class="pool-preview-strip">
			<div class="strip-head">
				<span class="strip-title display">{overlay.poolName}</span>
				<span class="strip-count tabular">{overlay.maps.length} maps in pool</span>
			</div>
			<div class="strip-covers">
				{#each overlay.maps.slice(0, 6) as map (map.id)}
					<div class="mini-map">
						<img src={map.coverUrl} alt={map.songName} />
						<span class="mini-key">{map.key}</span>
					</div>
				{/each}
			</div>
		</div>
	</footer>
</section>

<style>
	.waiting-scene {
		width: 1920px;
		height: 1080px;
		background: #000000;
		color: #ffffff;
		display: grid;
		grid-template-rows: 112px 1fr 212px;
		position: relative;
		overflow: hidden;
	}

	.grid-frame {
		position: absolute;
		inset: 0;
		pointer-events: none;
	}

	.v-seam {
		position: absolute;
		top: 112px;
		bottom: 212px;
		left: 50%;
		width: 2px;
		background: rgba(255, 255, 255, 0.14);
		transform: translateX(-50%);
	}

	/* === TOP BAR === */
	.top-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 56px;
		border-bottom: 2px solid #ffffff;
		background: #000000;
		z-index: 5;
	}

	.brand-lockup {
		display: flex;
		align-items: center;
		gap: 22px;
	}

	.logo-box {
		width: 68px;
		height: 68px;
		background: #ffffff;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.logo-box img {
		width: 50px;
		height: auto;
		display: block;
	}

	.brand-text {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.brand-full {
		font-size: 28px;
		font-weight: 900;
		letter-spacing: 0.02em;
		line-height: 1.05;
	}

	.round-pill {
		display: flex;
		align-items: stretch;
		border: 2px solid #ffffff;
	}

	.round-label {
		padding: 12px 24px;
		font-size: 20px;
		font-weight: 700;
		background: #000000;
		color: #ffffff;
	}

	.round-bo {
		padding: 12px 22px;
		font-size: 20px;
		font-weight: 900;
		background: #ffffff;
		color: #000000;
	}

	/* === MATCHUP STAGE === */
	.matchup-stage {
		position: relative;
		display: grid;
		grid-template-columns: 1fr 220px 1fr;
		align-items: center;
		padding: 0 56px;
		z-index: 4;
	}

	.vs-backdrop {
		position: absolute;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -52%);
		font-size: 360px;
		font-weight: 900;
		line-height: 1;
		opacity: 0.09;
		pointer-events: none;
		user-select: none;
		letter-spacing: -0.04em;
	}

	.player-panel {
		display: flex;
		flex-direction: column;
		gap: 22px;
		padding: 28px 36px;
		z-index: 2;
	}

	.player-panel.p1 {
		align-items: flex-start;
	}

	.player-panel.p2 {
		align-items: flex-end;
	}

	.side-tag {
		display: flex;
		align-items: center;
		gap: 12px;
		font-size: 18px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	.side-tag.right {
		justify-content: flex-end;
	}

	.side-dot {
		width: 14px;
		height: 14px;
		display: inline-block;
	}

	.p1-dot {
		background: var(--accent-p1);
	}

	.p2-dot {
		background: var(--accent-p2);
	}

	.country-chip {
		padding: 3px 10px;
		border: 1.5px solid rgba(255, 255, 255, 0.45);
		color: #ffffff;
		font-size: 15px;
		font-weight: 700;
	}

	.portrait-wrap {
		width: 268px;
		height: 268px;
		border: 3px solid #ffffff;
		position: relative;
		background: #141414;
	}

	.portrait-wrap img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.p1-portrait {
		box-shadow: -12px 12px 0 var(--accent-p1);
	}

	.p2-portrait {
		box-shadow: 12px 12px 0 var(--accent-p2);
	}

	.portrait-corner {
		position: absolute;
		bottom: -3px;
		right: -3px;
		width: 24px;
		height: 24px;
		background: #ffffff;
	}

	.portrait-corner.right {
		right: auto;
		left: -3px;
	}

	.player-title {
		font-size: 54px;
		font-weight: 900;
		line-height: 1.05;
		letter-spacing: -0.02em;
		color: #ffffff;
		margin-top: 4px;
	}

	.player-title.right {
		text-align: right;
	}

	.metrics-row {
		display: flex;
		gap: 32px;
		padding-top: 16px;
		border-top: 2px solid rgba(255, 255, 255, 0.24);
	}

	.metrics-row.right {
		justify-content: flex-end;
	}

	.metric {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.metric.right {
		align-items: flex-end;
	}

	.metric-val {
		font-size: 28px;
		font-weight: 700;
		color: #ffffff;
		line-height: 1;
	}

	.metric-name {
		font-size: 14px;
		font-weight: 500;
		color: var(--ink-muted);
	}

	/* === CENTER SEAL === */
	.center-seal {
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 3;
	}

	.seal-card {
		width: 192px;
		background: #ffffff;
		color: #000000;
		padding: 26px 18px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 14px;
		border: 3px solid #ffffff;
		box-shadow: 0 0 0 10px #000000, 0 0 0 12px rgba(255, 255, 255, 0.3);
	}

	.seal-heading {
		font-size: 15px;
		font-weight: 700;
		color: #000000;
		text-align: center;
	}

	.seal-vs {
		font-size: 56px;
		font-weight: 900;
		line-height: 1;
		color: #000000;
		letter-spacing: -0.04em;
	}

	.seal-frog {
		width: 68px;
		height: auto;
		display: block;
		animation: frogBreathe 4.2s ease-in-out infinite;
	}

	/* === BOTTOM DOCK === */
	.bottom-dock {
		border-top: 2px solid #ffffff;
		display: grid;
		grid-template-columns: 560px 1fr;
		background: #000000;
		z-index: 5;
	}

	.countdown-zone {
		padding: 22px 56px;
		border-right: 2px solid #ffffff;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 8px;
	}

	.countdown-meta {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.live-square {
		width: 12px;
		height: 12px;
		background: rgba(255, 255, 255, 0.3);
	}

	.live-square.running {
		background: #ffffff;
		animation: tallyPulse 1.1s steps(2, start) infinite;
	}

	.countdown-label {
		font-size: 18px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	.countdown-digits {
		font-size: 84px;
		font-weight: 900;
		line-height: 1;
		letter-spacing: -0.03em;
		color: #ffffff;
	}

	.pool-preview-strip {
		padding: 22px 56px;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 14px;
	}

	.strip-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
	}

	.strip-title {
		font-size: 20px;
		font-weight: 700;
		color: #ffffff;
	}

	.strip-count {
		font-size: 16px;
		font-weight: 500;
		color: var(--ink-secondary);
	}

	.strip-covers {
		display: flex;
		gap: 14px;
	}

	.mini-map {
		width: 92px;
		height: 92px;
		border: 2px solid rgba(255, 255, 255, 0.4);
		position: relative;
		overflow: hidden;
		background: #141414;
	}

	.mini-map img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
		filter: grayscale(35%) contrast(1.08);
	}

	.mini-key {
		position: absolute;
		bottom: 0;
		left: 0;
		right: 0;
		background: rgba(0, 0, 0, 0.85);
		color: #ffffff;
		font-size: 12px;
		font-weight: 700;
		padding: 2px 6px;
		text-align: center;
	}

	/* === ENTRANCE & AMBIENT ANIMATIONS === */
	.anim-in {
		animation: fadeSlideDown 520ms var(--ease-snap) both;
		animation-delay: var(--d, 0ms);
	}

	.anim-left {
		animation: slideInLeft 620ms var(--ease-snap) both;
		animation-delay: var(--d, 0ms);
	}

	.anim-right {
		animation: slideInRight 620ms var(--ease-snap) both;
		animation-delay: var(--d, 0ms);
	}

	.anim-up {
		animation: fadeSlideUp 560ms var(--ease-snap) both;
		animation-delay: var(--d, 0ms);
	}

	.anim-vs {
		animation: vsZoom 800ms var(--ease-snap) both;
	}

	@keyframes fadeSlideDown {
		from {
			opacity: 0;
			transform: translateY(-24px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@keyframes fadeSlideUp {
		from {
			opacity: 0;
			transform: translateY(28px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@keyframes slideInLeft {
		from {
			opacity: 0;
			transform: translateX(-48px);
		}
		to {
			opacity: 1;
			transform: translateX(0);
		}
	}

	@keyframes slideInRight {
		from {
			opacity: 0;
			transform: translateX(48px);
		}
		to {
			opacity: 1;
			transform: translateX(0);
		}
	}

	@keyframes vsZoom {
		from {
			opacity: 0;
			transform: translate(-50%, -52%) scale(0.88);
		}
		to {
			opacity: 0.09;
			transform: translate(-50%, -52%) scale(1);
		}
	}

	@keyframes frogBreathe {
		0%,
		100% {
			transform: scale(1);
		}
		50% {
			transform: scale(1.06);
		}
	}

	@keyframes tallyPulse {
		0% {
			opacity: 1;
		}
		100% {
			opacity: 0.2;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.anim-in,
		.anim-left,
		.anim-right,
		.anim-up,
		.anim-vs,
		.seal-frog,
		.live-square.running {
			animation: none;
		}
	}
</style>
