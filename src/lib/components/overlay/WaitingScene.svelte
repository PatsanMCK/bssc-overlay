<script lang="ts">
	import { onMount } from 'svelte';
	import { shouldShowCastersDock } from '$lib/casters';
	import { formatDifficulty, formatDuration, formatScore } from '$lib/format';
	import { computeWaitingCountdownSec, formatWaitingCountdown } from '$lib/overlayLogic';
	import {
		createDefaultWaitingLightshowConfig,
		normalizeWaitingLightshowConfig,
		resolveActiveLightshowQueue
	} from '$lib/waiting/lightshowConfig';
	import type { LightshowNowPlaying, WaitingLightshowConfig } from '$lib/waiting/types';
	import CastersDock from './CastersDock.svelte';
	import LightshowStage from './LightshowStage.svelte';
	import SabaMark from './SabaMark.svelte';
	import type { DiscordCastersLive, OverlayState, PlayerInfo } from '$lib/types';

	let {
		state: overlay,
		castersLive,
		monitorMode = false,
		fadeOutMs = 0,
		audioTail = false
	}: {
		state: OverlayState;
		castersLive?: DiscordCastersLive;
		monitorMode?: boolean;
		fadeOutMs?: number;
		audioTail?: boolean;
	} = $props();

	const showCasters = $derived(shouldShowCastersDock(castersLive, overlay.casters, 'waiting'));

	let lightshowConfig = $state<WaitingLightshowConfig>(createDefaultWaitingLightshowConfig());
	let lightshowConfigReady = $state(false);
	let nowMs = $state(Date.now());
	let nowPlaying = $state<LightshowNowPlaying | null>(null);

	const activeQueue = $derived(resolveActiveLightshowQueue(lightshowConfig, overlay.maps));

	$effect(() => {
		const cd = overlay.waiting.countdown;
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

	onMount(() => {
		let disposed = false;
		const readyFallback = setTimeout(() => {
			if (!disposed) lightshowConfigReady = true;
		}, 1200);

		const markConfigReady = () => {
			clearTimeout(readyFallback);
			if (!disposed) lightshowConfigReady = true;
		};

		void (async () => {
			try {
				const res = await fetch('/api/waiting/config', { cache: 'no-store' });
				if (res.ok && !disposed) {
					lightshowConfig = normalizeWaitingLightshowConfig(await res.json());
				}
			} catch {
				// Fall back to default config until SSE connects
			} finally {
				markConfigReady();
			}
		})();

		const eventSource = new EventSource('/api/waiting/events');
		const onServerConfig = (event: MessageEvent) => {
			if (disposed) return;
			try {
				lightshowConfig = normalizeWaitingLightshowConfig(JSON.parse(event.data));
				markConfigReady();
			} catch {
				// Ignore malformed SSE payload
			}
		};
		eventSource.addEventListener('config', onServerConfig);

		return () => {
			disposed = true;
			clearTimeout(readyFallback);
			eventSource.removeEventListener('config', onServerConfig);
			eventSource.close();
		};
	});

	const effectiveSeconds = $derived(computeWaitingCountdownSec(overlay.waiting.countdown, nowMs));
	const countdownDisplay = $derived(formatWaitingCountdown(effectiveSeconds));

	function fitPlayerName(node: HTMLElement, currentName: string) {
		const MAX_PX = 28;
		const MIN_SINGLE_PX = 15;
		const MIN_EXTREME_SINGLE_PX = 13.5;

		let textValue = currentName ?? '';
		let rafId = 0;
		let destroyed = false;

		function measureAndFit() {
			if (destroyed) return;
			const inner = node.firstElementChild as HTMLElement | null;
			const avail = node.clientWidth;
			if (!inner || avail <= 0) return;

			// 1. Try single unbroken line first (28px down to 15px)
			node.dataset.multiline = '0';
			node.style.fontSize = `${MAX_PX}px`;

			const fullW = inner.offsetWidth;
			if (fullW <= avail) return;

			let size = Math.max(MIN_SINGLE_PX, Math.floor(((avail / fullW) * MAX_PX) * 2) / 2);
			node.style.fontSize = `${size}px`;
			while (size > MIN_SINGLE_PX && inner.offsetWidth > avail) {
				size = Math.max(MIN_SINGLE_PX, size - 0.5);
				node.style.fontSize = `${size}px`;
			}
			if (inner.offsetWidth <= avail) return;

			// 2. Very long names (18+ chars): wrap at spaces if multi-word, else shrink single-line to 13.5px + ellipsis
			if (/\s/.test(textValue.trim())) {
				node.dataset.multiline = '1';
				let multiSize = 18;
				node.style.fontSize = `${multiSize}px`;
				while (multiSize > 14.5 && (node.scrollWidth > avail + 1 || node.scrollHeight > multiSize * 2.5)) {
					multiSize -= 0.5;
					node.style.fontSize = `${multiSize}px`;
				}
			} else {
				while (size > MIN_EXTREME_SINGLE_PX && inner.offsetWidth > avail) {
					size = Math.max(MIN_EXTREME_SINGLE_PX, size - 0.5);
					node.style.fontSize = `${size}px`;
				}
			}
		}

		function scheduleFit() {
			if (destroyed) return;
			cancelAnimationFrame(rafId);
			rafId = requestAnimationFrame(measureAndFit);
		}

		measureAndFit();
		const ro = new ResizeObserver(scheduleFit);
		ro.observe(node);

		const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
		fonts?.ready.then(scheduleFit).catch(() => {});
		fonts?.addEventListener?.('loadingdone', scheduleFit);

		return {
			update(nextName: string) {
				textValue = nextName ?? '';
				scheduleFit();
			},
			destroy() {
				destroyed = true;
				cancelAnimationFrame(rafId);
				ro.disconnect();
				fonts?.removeEventListener?.('loadingdone', scheduleFit);
			}
		};
	}
</script>

<section class="waiting-scene" class:audio-tail={audioTail} aria-hidden={audioTail || undefined}>
	{#snippet playerCard(slot: 'p1' | 'p2', player: PlayerInfo)}
		<article class="player-card {slot}">
			<div class="player-accent {slot}-accent" aria-hidden="true"></div>

			<div class="player-head">
				<span class="side-dot {slot}-dot"></span>
				<span class="seed-label tabular">Seed #{player.seed}</span>
				<span class="country-chip">{player.country}</span>
			</div>

			<div class="player-body">
				<div class="portrait-wrap {slot}-portrait">
					{#if player.avatarUrl}
						<img src={player.avatarUrl} alt={player.name} />
					{/if}
					<div class="portrait-corner"></div>
				</div>

				<div class="player-meta">
					<h2 class="player-name display" data-multiline="0" use:fitPlayerName={player.name}>
						<span class="player-name-inner">{player.name}</span>
					</h2>
					<div class="pp-block tabular">
						<span class="pp-val display">{formatScore(Math.round(Number(player.pp) || 0))}</span>
						<span class="pp-label">
							{player.source === 'beatleader' ? 'BeatLeader PP' : 'ScoreSaber PP'}
						</span>
					</div>
				</div>
			</div>
		</article>
	{/snippet}

	<main class="stage-grid">
		<div class="viewer-column">
			{#if lightshowConfigReady}
				<LightshowStage
					entries={activeQueue}
					loop={lightshowConfig.loop}
					playbackMode={lightshowConfig.playbackMode}
					masterVolume={lightshowConfig.masterVolume}
					useMapEnvironment={lightshowConfig.useMapEnvironment}
					reloadNonce={lightshowConfig.reloadNonce}
					{monitorMode}
					{fadeOutMs}
					onnowplaying={(song) => {
						nowPlaying = song;
					}}
				/>
			{/if}
		</div>

		<aside class="matchup-rail" aria-label="Matchup">
			{@render playerCard('p1', overlay.p1)}

			<div class="vs-divider">
				<span class="vs-rule"></span>
				<div class="vs-seal">
					<span class="vs-headline">{overlay.waiting.headline}</span>
					<div class="vs-center-row">
						<span class="vs-stamp display">VS</span>
						<div class="vs-frog-wrap">
							<SabaMark class="vs-frog" />
						</div>
					</div>
				</div>
				<span class="vs-rule"></span>
			</div>

			{@render playerCard('p2', overlay.p2)}
		</aside>
	</main>

	<footer class="bottom-dock" class:has-casters={showCasters}>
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

		<div class="now-playing-strip">
			{#if nowPlaying}
				<div class="np-cover">
					{#if nowPlaying.coverUrl}
						<img src={nowPlaying.coverUrl} alt={nowPlaying.name} />
					{:else}
						<span class="np-cover-fallback display">LS</span>
					{/if}
				</div>

				<div class="np-details">
					<div class="np-top-row">
						<span class="np-kicker">Now Playing</span>
						{#if nowPlaying.key}
							<span class="np-key tabular">!bsr {nowPlaying.key}</span>
						{/if}
						<span class="np-diff display">{formatDifficulty(nowPlaying.difficulty)}</span>
						{#if nowPlaying.characteristic && nowPlaying.characteristic !== 'Standard'}
							<span class="np-char">{nowPlaying.characteristic}</span>
						{/if}
					</div>

					<div class="np-title-row">
						<span class="np-title display">{nowPlaying.name}</span>
						{#if nowPlaying.artist || nowPlaying.mapper}
							<span class="np-sub">
								{#if nowPlaying.artist}{nowPlaying.artist}{/if}
								{#if nowPlaying.artist && nowPlaying.mapper} · {/if}
								{#if nowPlaying.mapper}Mapped by {nowPlaying.mapper}{/if}
							</span>
						{/if}
					</div>

					<div class="np-progress-row">
						<div class="np-bar-track">
							<div class="np-bar-fill" style:width="{nowPlaying.progressPercent}%"></div>
						</div>
						<span class="np-time tabular">
							{formatDuration(nowPlaying.currentSeconds)} / {formatDuration(nowPlaying.durationSeconds)}
						</span>
					</div>
				</div>
			{:else}
				<div class="np-idle">
					<div class="np-idle-head">
						<span class="np-pool-name display">{overlay.poolName}</span>
						<span class="np-pool-count tabular">
							{activeQueue.length > 0
								? `${activeQueue.length} maps queued`
								: `${overlay.maps.length} maps in pool`}
						</span>
					</div>
					<span class="np-idle-sub">
						{activeQueue.length > 0
							? 'Syncing lightshow preview and audio stream...'
							: 'Waiting for lightshow queue selection'}
					</span>
				</div>
			{/if}
		</div>

		{#if showCasters}
			<div class="casters-zone">
				<CastersDock
					settings={overlay.casters}
					live={castersLive}
					scene="waiting"
					variant="compact"
				/>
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
		grid-template-rows: 1fr 128px;
		position: relative;
		overflow: hidden;
	}

	.waiting-scene.audio-tail {
		position: absolute;
		inset: 0;
		opacity: 0;
		pointer-events: none;
		z-index: -1;
	}

	/* === MAIN STAGE: FULL-BLEED CHROVIEWER WITH FLOATING MATCHUP OVERLAY === */
	.stage-grid {
		min-height: 0;
		position: relative;
		overflow: hidden;
		z-index: 4;
	}

	.matchup-rail {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 0;
		width: 464px;
		z-index: 4;
		pointer-events: none;
		display: grid;
		grid-template-rows: 1fr auto 1fr;
		padding: 20px 24px;
		gap: 14px;
		min-height: 0;
	}

	.player-card {
		position: relative;
		background: color-mix(in srgb, var(--bg-plate) 82%, transparent);
		backdrop-filter: blur(6px);
		-webkit-backdrop-filter: blur(6px);
		border: 1.5px solid var(--line-bold);
		box-shadow: 8px 8px 0 rgba(0, 0, 0, 0.52);
		padding: 20px 20px 20px 24px;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 16px;
		min-height: 0;
	}

	.player-accent {
		position: absolute;
		top: -1px;
		bottom: -1px;
		left: -1px;
		width: 6px;
	}

	.p1-accent {
		background: var(--accent-p1);
	}

	.p2-accent {
		background: var(--accent-p2);
	}

	.player-head {
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: 15px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	.side-dot {
		width: 11px;
		height: 11px;
		display: inline-block;
		flex-shrink: 0;
	}

	.p1-dot {
		background: var(--accent-p1);
	}

	.p2-dot {
		background: var(--accent-p2);
	}

	.seed-label {
		color: var(--ink-secondary);
	}

	.country-chip {
		margin-left: auto;
		padding: 2px 8px;
		border: 1.5px solid var(--line-bold);
		color: var(--ink-primary);
		font-size: 13px;
		font-weight: 700;
	}

	.player-body {
		display: flex;
		align-items: center;
		gap: 18px;
		min-width: 0;
	}

	.portrait-wrap {
		width: 112px;
		height: 112px;
		flex-shrink: 0;
		border: 2.5px solid var(--line-strong);
		background: var(--bg-elevated);
		position: relative;
	}

	.portrait-wrap img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.p1-portrait {
		box-shadow: -8px 8px 0 var(--accent-p1);
	}

	.p2-portrait {
		box-shadow: -8px 8px 0 var(--accent-p2);
	}

	.portrait-corner {
		position: absolute;
		bottom: -2.5px;
		right: -2.5px;
		width: 14px;
		height: 14px;
		background: var(--line-strong);
	}

	.player-meta {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.player-name {
		font-size: 28px;
		font-weight: 900;
		line-height: 1.12;
		letter-spacing: -0.02em;
		color: var(--ink-primary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		min-width: 0;
	}

	.player-name-inner {
		display: inline-block;
	}

	.player-name:global([data-multiline='1']) {
		white-space: normal;
		display: -webkit-box;
		line-clamp: 2;
		-webkit-line-clamp: 2;
		-webkit-box-orient: vertical;
		word-break: normal;
		overflow-wrap: break-word;
	}

	.player-name:global([data-multiline='1']) .player-name-inner {
		display: inline;
	}

	.pp-block {
		padding-top: 10px;
		border-top: 1.5px solid var(--line-subtle);
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.pp-val {
		font-size: 22px;
		font-weight: 700;
		color: var(--ink-primary);
		line-height: 1.05;
	}

	.pp-label {
		font-size: 13px;
		font-weight: 500;
		color: var(--ink-muted);
	}

	/* === VS DIVIDER === */
	.vs-divider {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.vs-rule {
		flex: 1;
		height: 2px;
		background: var(--line-bold);
	}

	.vs-seal {
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		border: 2px solid var(--line-strong);
		padding: 16px 28px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		box-shadow: 8px 8px 0 rgba(0, 0, 0, 0.58);
	}

	.vs-headline {
		font-size: 14px;
		font-weight: 700;
		letter-spacing: 0.02em;
		color: var(--ink-on-invert);
		text-align: center;
		max-width: 260px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.vs-center-row {
		display: flex;
		align-items: center;
		gap: 14px;
	}

	.vs-stamp {
		font-size: 42px;
		font-weight: 900;
		line-height: 1;
		letter-spacing: -0.04em;
		color: var(--ink-on-invert);
	}

	.vs-frog-wrap {
		height: 52px;
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.vs-frog-wrap :global(.vs-frog) {
		max-width: 52px;
		max-height: 52px;
		width: auto;
		height: auto;
		object-fit: contain;
		display: block;
	}

	/* === CHROVIEWER STAGE === */
	.viewer-column {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		z-index: 1;
		min-width: 0;
		min-height: 0;
		background: #000000;
	}

	/* === COMPACT BOTTOM DOCK (128px) === */
	.bottom-dock {
		position: relative;
		z-index: 5;
		border-top: 2px solid var(--line-strong);
		background: var(--bg-ground);
		display: grid;
		grid-template-columns: 464px 1fr;
		min-height: 0;
	}

	.bottom-dock.has-casters {
		grid-template-columns: 464px 1fr 440px;
	}

	.countdown-zone {
		padding: 16px 28px;
		border-right: 2px solid var(--line-strong);
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 6px;
		min-width: 0;
	}

	.countdown-meta {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.live-square {
		width: 10px;
		height: 10px;
		background: var(--ink-muted);
		flex-shrink: 0;
	}

	.live-square.running {
		background: var(--accent-p1);
	}

	.countdown-label {
		font-size: 14px;
		font-weight: 600;
		color: var(--ink-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.countdown-digits {
		font-size: 52px;
		font-weight: 900;
		line-height: 0.96;
		letter-spacing: -0.03em;
		color: var(--ink-primary);
	}

	.countdown-digits.has-hours {
		font-size: 40px;
	}

	.countdown-digits.is-long {
		font-size: 32px;
	}

	/* === NOW PLAYING STRIP === */
	.now-playing-strip {
		padding: 16px 32px;
		display: flex;
		align-items: center;
		gap: 20px;
		min-width: 0;
	}

	.np-cover {
		width: 84px;
		height: 84px;
		flex-shrink: 0;
		border: 2px solid var(--line-strong);
		background: var(--bg-elevated);
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
	}

	.np-cover img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.np-cover-fallback {
		font-size: 20px;
		font-weight: 900;
		color: var(--ink-muted);
	}

	.np-details {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.np-top-row {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}

	.np-kicker {
		font-size: 12px;
		font-weight: 700;
		color: var(--ink-secondary);
		margin-right: 4px;
	}

	.np-key {
		padding: 2px 7px;
		border: 1.5px solid var(--line-bold);
		color: var(--ink-primary);
		font-size: 11px;
		font-weight: 700;
	}

	.np-diff {
		padding: 2px 8px;
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		font-size: 11px;
		font-weight: 900;
	}

	.np-char {
		padding: 2px 7px;
		border: 1.5px solid var(--line-strong);
		color: var(--ink-primary);
		font-size: 11px;
		font-weight: 700;
	}

	.np-title-row {
		display: flex;
		align-items: baseline;
		gap: 12px;
		min-width: 0;
	}

	.np-title {
		font-size: 22px;
		font-weight: 700;
		color: var(--ink-primary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		flex-shrink: 1;
		min-width: 0;
	}

	.np-sub {
		font-size: 14px;
		font-weight: 500;
		color: var(--ink-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		flex-shrink: 1;
		min-width: 0;
	}

	.np-progress-row {
		display: flex;
		align-items: center;
		gap: 14px;
	}

	.np-bar-track {
		flex: 1;
		height: 4px;
		background: var(--line-subtle);
		overflow: hidden;
	}

	.np-bar-fill {
		height: 100%;
		background: var(--line-strong);
		transition: width 240ms linear;
	}

	.np-time {
		font-size: 13px;
		font-weight: 600;
		color: var(--ink-secondary);
		flex-shrink: 0;
	}

	.np-idle {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
	}

	.np-idle-head {
		display: flex;
		align-items: baseline;
		gap: 14px;
	}

	.np-pool-name {
		font-size: 20px;
		font-weight: 700;
		color: var(--ink-primary);
	}

	.np-pool-count {
		font-size: 13px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	.np-idle-sub {
		font-size: 14px;
		color: var(--ink-muted);
	}

	.casters-zone {
		padding: 0 24px;
		border-left: 2px solid var(--line-strong);
		display: flex;
		align-items: center;
		min-width: 0;
	}
</style>
