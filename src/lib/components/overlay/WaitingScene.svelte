<script lang="ts">
	import { shouldShowCastersDock } from '$lib/casters';
	import { formatScore } from '$lib/format';
	import { computeWaitingCountdownSec, formatWaitingCountdown } from '$lib/overlayLogic';
	import BroadcastTopBar from './BroadcastTopBar.svelte';
	import CastersDock from './CastersDock.svelte';
	import SabaMark from './SabaMark.svelte';
	import type { DiscordCastersLive, OverlayState, PlayerInfo } from '$lib/types';

	let { state: overlay, castersLive }: { state: OverlayState; castersLive?: DiscordCastersLive } =
		$props();

	const showCasters = $derived(shouldShowCastersDock(castersLive, overlay.casters, 'waiting'));

	let nowMs = $state(Date.now());

	$effect(() => {
		const cd = overlay.waiting.countdown;
		// Track startedAtMs & targetTimeMs so nowMs refreshes immediately when a running timer resets
		cd.startedAtMs;
		cd.targetTimeMs;
		if (!cd.running) return;
		const initialNow = Date.now();
		nowMs = initialNow;
		if (computeWaitingCountdownSec(cd, initialNow) <= 0) return;
		const timer = setInterval(() => {
			const now = Date.now();
			nowMs = now;
			if (computeWaitingCountdownSec(cd, now) <= 0) {
				clearInterval(timer);
			}
		}, 1000);
		return () => clearInterval(timer);
	});

	const effectiveSeconds = $derived(computeWaitingCountdownSec(overlay.waiting.countdown, nowMs));

	const countdownDisplay = $derived(formatWaitingCountdown(effectiveSeconds));
</script>

<section class="waiting-scene">
	<div class="ov-grid-frame" aria-hidden="true"><div class="v-seam"></div></div>

	<BroadcastTopBar
		tournamentName={overlay.tournamentName}
		roundName={overlay.roundName}
		bestOf={overlay.bestOf}
	/>

	{#snippet playerPanel(slot: 'p1' | 'p2', player: PlayerInfo)}
		{@const isRight = slot === 'p2'}
		<article class="player-panel {slot}">
			<div class="side-tag" class:right={isRight}>
				{#if !isRight}<span class="side-dot p1-dot"></span><span>Seed #{player.seed}</span><span class="country-chip">{player.country}</span>
				{:else}<span class="country-chip">{player.country}</span><span>Seed #{player.seed}</span><span class="side-dot p2-dot"></span>{/if}
			</div>
			<div class="portrait-wrap {slot}-portrait">
				{#if player.avatarUrl}
					<img src={player.avatarUrl} alt={player.name} />
				{/if}
				<div class="portrait-corner" class:right={isRight}></div>
			</div>
			<h1 class="player-title display" class:right={isRight}>{player.name}</h1>
			<div class="metrics-row tabular" class:right={isRight}>
				<div class="metric" class:right={isRight}>
					<span class="metric-val display">{formatScore(Math.round(Number(player.pp) || 0))}</span>
					<span class="metric-name">{player.source === 'beatleader' ? 'BeatLeader PP' : 'ScoreSaber PP'}</span>
				</div>
			</div>
		</article>
	{/snippet}

	<main class="matchup-stage">
		{@render playerPanel('p1', overlay.p1)}
		<div class="center-seal">
			<div class="seal-card">
				<svg class="winter-seal-snow" viewBox="0 0 198 20" aria-hidden="true">
					<path
						d="M0 11 L198 11 L198 14 C180 14.5 160 16.8 136 16 C112 15.2 90 17.2 64 16.4 C40 15.6 18 14.5 0 14 Z"
						fill="#9cd6ff"
					/>
					<path
						d="M0 11 C12 6.8 32 2.5 56 2.5 C80 2.5 96 5.5 118 5.5 C140 5.5 156 2.8 176 3.5 C186 3.9 193 7 198 10.8 L198 12.6 C178 13.2 158 15 134 14.2 C110 13.5 88 15.4 62 14.6 C38 14 18 13 0 12.6 Z"
						fill="#f0f7ff"
					/>
				</svg>
				<span class="seal-heading">{overlay.waiting.headline}</span>
				<div class="seal-vs display">VS</div>
				<div class="seal-frog-wrap">
					<SabaMark class="seal-frog" />
				</div>
			</div>
		</div>
		{@render playerPanel('p2', overlay.p2)}
	</main>

	<!-- Bottom Countdown, Map Pool & Dedicated Commentary Bay -->
	<footer class="bottom-dock" class:has-casters={showCasters}>
		<svg class="winter-dock-drift drift-left" viewBox="0 0 220 15" preserveAspectRatio="none" aria-hidden="true">
			<path d="M0 10 C18 11.8 46 13.4 82 13 C118 12.6 156 13.6 188 12.6 C204 12.1 214 11.2 220 10 L220 10.6 C192 10.6 154 11.2 114 11 C74 10.8 36 10.6 0 10 Z" fill="#9cd6ff" />
			<path d="M0 10 C22 5.2 52 2.4 88 2.8 C126 3.2 156 6.2 184 5.4 C200 5 212 7.2 220 10 C196 10.9 156 11.8 114 11.4 C72 11 32 11.2 0 10 Z" fill="#f0f7ff" />
		</svg>
		<svg class="winter-dock-drift drift-mid" viewBox="0 0 270 15" preserveAspectRatio="none" aria-hidden="true">
			<path d="M0 10 C24 12 58 13.4 98 12.8 C140 12.2 182 13.8 222 12.6 C244 12 260 11.2 270 10 L270 10.6 C236 10.6 188 11.2 138 11 C88 10.8 38 10.6 0 10 Z" fill="#9cd6ff" />
			<path d="M0 10 C28 6.4 58 4 94 4.4 C132 4.8 164 2 204 2.4 C236 2.8 256 6 270 10 C236 11 188 11.8 138 11.4 C88 11 36 11.4 0 10 Z" fill="#f0f7ff" />
		</svg>
		<svg class="winter-dock-drift drift-right" viewBox="0 0 185 15" preserveAspectRatio="none" aria-hidden="true">
			<path d="M0 10 C18 11.8 46 13.2 82 12.6 C118 12.1 148 13.2 172 11.8 C178 11.4 182 10.8 185 10 L185 10.5 C154 10.6 118 11 82 10.8 C46 10.6 18 10.5 0 10 Z" fill="#9cd6ff" />
			<path d="M0 10 C24 5.6 52 3 86 3.4 C118 3.8 146 5.8 185 10 C156 11 118 11.8 82 11.4 C46 11 18 11.2 0 10 Z" fill="#f0f7ff" />
		</svg>
		<div class="countdown-zone">
			<div class="countdown-meta">
				<span class="live-square" class:running={overlay.waiting.countdown.running}></span>
				<span class="countdown-label">{overlay.waiting.countdown.label}</span>
			</div>
			<div
				class="countdown-digits display tabular"
				class:has-hours={countdownDisplay.hasHours}
				class:is-long={countdownDisplay.isLong}
			>
				{countdownDisplay.text}
			</div>
		</div>

		<div class="pool-preview-strip">
			<div class="strip-head">
				<span class="strip-title display">{overlay.poolName}</span>
				<span class="strip-count tabular">{overlay.maps.length} maps in pool</span>
			</div>
			<div class="strip-covers">
				{#each overlay.maps.slice(0, 6) as map (map.id)}
					<div class="mini-map">
						{#if map.coverUrl}
							<img src={map.coverUrl} alt={map.songName} />
						{/if}
						<span class="mini-key">{map.key}</span>
					</div>
				{/each}
				{#if overlay.maps.length > 6}
					<div class="mini-map mini-more display tabular">+{overlay.maps.length - 6}</div>
				{/if}
			</div>
		</div>

		{#if showCasters}
			<div class="casters-zone">
				<CastersDock settings={overlay.casters} live={castersLive} scene="waiting" variant="bay" />
			</div>
		{/if}
	</footer>
</section>

<style>
	.waiting-scene {
		width: 1920px;
		height: 1080px;
		background: var(--bg-ground);
		color: var(--ink-primary);
		display: grid;
		grid-template-rows: 112px 1fr 212px;
		position: relative;
		overflow: hidden;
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

	/* === MATCHUP STAGE === */
	.matchup-stage {
		position: relative;
		display: grid;
		grid-template-columns: 1fr 220px 1fr;
		align-items: center;
		padding: 0 56px;
		z-index: 4;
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
		background: var(--bg-elevated);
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
		position: relative;
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		padding: 26px 18px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 14px;
		border: 3px solid var(--line-strong);
		box-shadow: 0 0 0 10px var(--bg-ground), 0 0 0 12px rgba(255, 255, 255, 0.3);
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

	.seal-frog-wrap {
		position: relative;
		width: 68px;
		height: 61px;
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		contain: layout style;
	}

	.seal-frog-wrap :global(.seal-frog) {
		position: absolute;
		width: 272px;
		height: auto;
		max-width: none;
		display: block;
		transform-origin: 50% 50%;
		will-change: transform;
		backface-visibility: hidden;
		transform: translate3d(0, 0, 0) scale3d(0.25, 0.25, 1) rotateZ(0.02deg);
		animation: frogBreathe 3.8s cubic-bezier(0.37, 0, 0.63, 1) infinite;
	}

	/* === BOTTOM DOCK === */
	.bottom-dock {
		position: relative;
		border-top: 2px solid var(--line-strong);
		display: grid;
		grid-template-columns: 560px 1fr;
		background: var(--bg-ground);
		z-index: 5;
	}

	.bottom-dock.has-casters {
		grid-template-columns: 470px 1fr 450px;
	}

	.bottom-dock.has-casters .countdown-zone,
	.bottom-dock.has-casters .pool-preview-strip {
		padding: 22px 36px;
	}

	.casters-zone {
		padding: 22px 36px;
		border-left: 2px solid var(--line-strong);
		display: flex;
		align-items: center;
	}

	.countdown-zone {
		padding: 22px 56px;
		border-right: 2px solid var(--line-strong);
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

	.countdown-digits.has-hours {
		font-size: 56px;
	}

	.countdown-digits.is-long {
		font-size: 46px;
	}

	.bottom-dock.has-casters .countdown-digits.has-hours {
		font-size: 52px;
	}

	.bottom-dock.has-casters .countdown-digits.is-long {
		font-size: 42px;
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
		background: var(--bg-elevated);
	}

	.mini-more {
		background: var(--bg-plate);
		border-color: var(--line-mid);
		color: var(--ink-secondary);
		font-size: 20px;
		font-weight: 700;
		display: flex;
		align-items: center;
		justify-content: center;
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

	/* === AMBIENT ANIMATIONS === */
	@keyframes frogBreathe {
		0%, 100% { transform: translate3d(0, 0, 0) scale3d(0.25, 0.25, 1) rotateZ(0.02deg); }
		50% { transform: translate3d(0, -0.75px, 0) scale3d(0.259, 0.262, 1) rotateZ(0.02deg); }
	}
	@keyframes tallyPulse { 0% { opacity: 1; } 100% { opacity: 0.2; } }

	@media (prefers-reduced-motion: reduce) {
		.seal-frog-wrap :global(.seal-frog),
		.live-square.running {
			animation: none;
		}
	}

	.winter-seal-snow {
		display: none;
		position: absolute;
		top: -14px;
		left: -3px;
		width: calc(100% + 6px);
		height: 20px;
		pointer-events: none;
		z-index: 4;
	}

	.winter-dock-drift {
		display: none;
		position: absolute;
		top: -12px;
		height: 15px;
		pointer-events: none;
		z-index: 6;
	}

	.winter-dock-drift.drift-left {
		left: 44px;
		width: 220px;
	}

	.winter-dock-drift.drift-mid {
		left: 615px;
		width: 270px;
	}

	.bottom-dock.has-casters .winter-dock-drift.drift-mid {
		left: 530px;
	}

	.winter-dock-drift.drift-right {
		right: 90px;
		width: 185px;
	}

	.bottom-dock.has-casters .winter-dock-drift.drift-right {
		right: 120px;
	}

	:global(.stage-root[data-theme='winter']) .winter-seal-snow,
	:global(.stage-root[data-theme='winter']) .winter-dock-drift {
		display: block;
	}

	:global(.stage-root[data-theme='winter']) .v-seam {
		background: rgba(156, 214, 255, 0.24);
	}

	:global(.stage-root[data-theme='winter']) .seal-frog-wrap {
		height: 72px;
	}

	:global(.stage-root[data-theme='winter']) .seal-frog-wrap :global(.saba-mark-winter) {
		width: 240px;
	}

	:global(.stage-root[data-theme='winter']) .seal-card {
		background: linear-gradient(
			135deg,
			var(--bg-invert) 0 38%,
			#dceeff 38% 44%,
			var(--bg-invert) 44% 100%
		);
		border-color: var(--line-strong);
		box-shadow:
			0 0 0 10px var(--bg-ground),
			0 0 0 12px rgba(156, 214, 255, 0.45),
			16px 16px 0 var(--winter-ice);
	}
</style>
