<script lang="ts">
	import { untrack } from 'svelte';
	import { shouldShowCastersDock } from '$lib/casters';
	import { formatAcc, formatDifficulty, formatDuration } from '$lib/format';
	import {
		computeFadeGain,
		computePreviewTargetVolume,
		shouldShowPreviewShowcase
	} from '$lib/overlayLogic';
	import { resolvePreviewFile } from '$lib/previewMedia';
	import type { DiscordCastersLive, OverlayState, PlayerInfo, PreviewFileInfo } from '$lib/types';
	import CastersDock from './CastersDock.svelte';
	import SabaMark from './SabaMark.svelte';
	import ScorePips from './ScorePips.svelte';

	let {
		state: overlay,
		castersLive,
		monitorMode = false,
		availableFiles = [],
		filesLoaded = true,
		fadeOutMs = 0,
		audioTail = false
	}: {
		state: OverlayState;
		castersLive?: DiscordCastersLive;
		monitorMode?: boolean;
		availableFiles?: PreviewFileInfo[];
		filesLoaded?: boolean;
		fadeOutMs?: number;
		audioTail?: boolean;
	} = $props();

	const showCasters = $derived(shouldShowCastersDock(castersLive, overlay.casters, 'preview'));

	let videoEl = $state<HTMLVideoElement | null>(null);
	let blurCanvasEl = $state<HTMLCanvasElement | null>(null);
	let videoFailed = $state(false);
	let videoEnded = $state(false);
	let videoFrameReady = $state(false);
	let autoplayMutedFallback = $state(false);
	let pendingRestart = false;
	let elapsedPlaybackSec = $state(0);

	const winsNeeded = $derived(Math.ceil(overlay.bestOf / 2));

	// Accumulate active preview playback time only while video is playing and before showcase blur activates
	$effect(() => {
		if (!hasVideo || !overlay.preview.playing || videoFailed || isBlurredShowcase) return;
		const tick = setInterval(() => {
			if (videoEl && !videoEl.paused && !videoEl.ended && videoEl.readyState >= 2) {
				elapsedPlaybackSec += 0.25;
			}
		}, 250);
		return () => clearInterval(tick);
	});

	const selectedMap = $derived(
		overlay.maps.find((m) => m.id === overlay.preview.mapId) ??
			overlay.maps.find((m) => m.id === overlay.activeMapId) ??
			overlay.maps[0] ??
			null
	);

	// Derive primitive file metadata so unrelated state broadcasts never retrigger video effects,
	// while file size/version updates (e.g. finished copying or optimizing) recover cleanly
	const resolvedFile = $derived(resolvePreviewFile(overlay, availableFiles));

	const resolvedUrl = $derived(resolvedFile?.url ?? null);
	const resolvedSig = $derived(
		resolvedFile ? `${resolvedFile.url}:${resolvedFile.sizeBytes}` : null
	);

	const hasVideo = $derived(filesLoaded && resolvedUrl !== null && !videoFailed);

	let lastSig: string | null = null;
	let lastRestartToken: number | null = null;
	let lastMutedProp: boolean | null = null;
	let lastVolEl: HTMLVideoElement | null = null;

	// Split showcase keeps the video audible in the background but pulls it under the cards.
	const VOLUME_RAMP_MS = 650;
	let volumeRaf = 0;

	// Reset error, fallback mute, & 20s blur timer ONLY when the actual video URL or file size changes
	$effect(() => {
		const sig = resolvedSig;
		if (sig !== lastSig) {
			lastSig = sig;
			videoFailed = false;
			videoEnded = false;
			videoFrameReady = false;
			autoplayMutedFallback = false;
			elapsedPlaybackSec = 0;
		}
	});

	// Clear autoplay-mute fallback when operator explicitly toggles muted setting
	$effect(() => {
		const m = overlay.preview.muted;
		if (lastMutedProp !== null && m !== lastMutedProp) {
			autoplayMutedFallback = false;
		}
		lastMutedProp = m;
	});

	function tryPlay(el: HTMLVideoElement) {
		el.play().catch(() => {
			if (!el.muted) {
				autoplayMutedFallback = true;
				el.muted = true;
				el.play().catch(() => {});
			}
		});
	}

	// Restart playback ONLY when operator explicitly bumps restartToken
	$effect(() => {
		const token = overlay.preview.restartToken;
		if (lastRestartToken === null) {
			lastRestartToken = token;
			return;
		}
		if (token !== lastRestartToken) {
			lastRestartToken = token;
			videoFailed = false;
			videoEnded = false;
			elapsedPlaybackSec = 0;
			const el = untrack(() => videoEl);
			const shouldPlay = untrack(() => overlay.preview.playing);
			if (el && el.readyState >= 1) {
				el.currentTime = 0;
				if (shouldPlay) tryPlay(el);
			} else {
				pendingRestart = true;
			}
		}
	});

	// Sync mute, loop, and volume without restarting playback. Volume eases down to the
	// showcase level when the blur/split layer appears and back up when it closes;
	// the transition fade-out below takes priority while leaving Preview.
	$effect(() => {
		const el = videoEl;
		if (!el) return;
		el.muted = monitorMode || overlay.preview.muted || autoplayMutedFallback;
		el.loop = overlay.preview.loop;
		if (fadeOutMs > 0) return;

		const target = computePreviewTargetVolume(
			overlay.preview.volume,
			overlay.preview.showcaseVolume,
			isBlurredShowcase
		);
		if (el !== lastVolEl) {
			lastVolEl = el;
			el.volume = target;
			return;
		}
		const from = el.volume;
		if (Math.abs(target - from) < 0.005) {
			el.volume = target;
			return;
		}
		const startedAt = performance.now();
		const step = (now: number) => {
			const t = Math.min(1, Math.max(0, (now - startedAt) / VOLUME_RAMP_MS));
			const eased = 1 - (1 - t) * (1 - t);
			el.volume = Math.max(0, Math.min(1, from + (target - from) * eased));
			if (t < 1) volumeRaf = requestAnimationFrame(step);
			else volumeRaf = 0;
		};
		volumeRaf = requestAnimationFrame(step);
		return () => {
			if (volumeRaf) cancelAnimationFrame(volumeRaf);
			volumeRaf = 0;
		};
	});

	// Smooth perceptual (quadratic ease-out) audio fade-out when transitioning away from Preview
	$effect(() => {
		const durationMs = fadeOutMs;
		const el = untrack(() => videoEl);
		const isMuted = monitorMode || overlay.preview.muted || autoplayMutedFallback;
		if (!el || durationMs <= 0 || isMuted) return;
		if (volumeRaf) {
			cancelAnimationFrame(volumeRaf);
			volumeRaf = 0;
		}

		const fallbackVol = untrack(() =>
			computePreviewTargetVolume(
				overlay.preview.volume,
				overlay.preview.showcaseVolume,
				isBlurredShowcase
			)
		);
		const startVol = el.volume > 0 ? el.volume : fallbackVol;
		if (startVol <= 0) return;
		const startedAt = performance.now();
		let rafId = 0;

		const step = (now: number) => {
			const gain = computeFadeGain(now - startedAt, durationMs);
			el.volume = Math.max(0, Math.min(1, startVol * gain));
			if (gain > 0) {
				rafId = requestAnimationFrame(step);
			} else {
				el.volume = 0;
				el.pause();
			}
		};

		rafId = requestAnimationFrame(step);
		return () => {
			if (rafId) cancelAnimationFrame(rafId);
		};
	});

	// Sync play/pause state only when videoEl, resolvedUrl, fadeOutMs, or playing flag changes
	$effect(() => {
		const el = videoEl;
		const url = resolvedUrl;
		const canPlay = overlay.preview.playing && fadeOutMs === 0;
		if (!el || !url) return;

		if (canPlay) {
			if (el.paused) tryPlay(el);
		} else if (!el.paused && fadeOutMs === 0) {
			el.pause();
		}
	});

	function handleLoadedMetadata() {
		if (!pendingRestart || !videoEl) return;
		pendingRestart = false;
		videoEl.currentTime = 0;
		if (overlay.preview.playing && fadeOutMs === 0) tryPlay(videoEl);
	}

	const blurDelay = $derived(
		typeof overlay.preview.blurAfterSeconds === 'number' ? overlay.preview.blurAfterSeconds : 20
	);

	const isBlurredShowcase = $derived(
		shouldShowPreviewShowcase({
			hasVideo,
			forceShowcase: overlay.preview.forceShowcase,
			blurAfterSeconds: blurDelay,
			elapsedSec: elapsedPlaybackSec,
			ended: videoEnded
		})
	);

	// Downscaled 480x270 canvas blur (~2fps) avoids running a 60fps 1080p GPU Gaussian blur on <video>
	$effect(() => {
		const active = isBlurredShowcase;
		const frameReady = videoFrameReady;
		const canvas = blurCanvasEl;
		const el = untrack(() => videoEl);
		if (!active || !frameReady || !canvas || !el || audioTail) return;

		const ctx = canvas.getContext('2d');
		if (!ctx) return;

		const paint = () => {
			if (el.readyState < 2) return;
			try {
				ctx.save();
				ctx.filter = 'blur(6px) brightness(0.4) contrast(1.06)';
				ctx.drawImage(el, -14, -8, 508, 286);
				ctx.restore();
			} catch {
				// Ignore transient decode/draw errors
			}
		};

		paint();
		if (monitorMode) return;
		const tick = setInterval(() => {
			if (!el.paused && !el.ended) paint();
		}, 500);
		return () => clearInterval(tick);
	});

	const pickedByName = $derived.by(() => {
		if (!selectedMap) return null;
		if (selectedMap.status === 'tiebreaker') return 'Tiebreaker';
		if (selectedMap.status === 'picked' && selectedMap.actionedBy) {
			const p = selectedMap.actionedBy === 'p1' ? overlay.p1 : overlay.p2;
			return `Picked by ${p.name}`;
		}
		return null;
	});

	const protectedByName = $derived.by(() => {
		if (!selectedMap || !selectedMap.protectedBy) return null;
		const p = selectedMap.protectedBy === 'p1' ? overlay.p1 : overlay.p2;
		return `Protected by ${p.name}`;
	});
</script>

<section class="preview-scene" class:audio-tail={audioTail} aria-hidden={audioTail || undefined}>
	{#if hasVideo && resolvedUrl}
		<video
			bind:this={videoEl}
			class="preview-video"
			src={resolvedUrl}
			preload={monitorMode ? 'metadata' : 'auto'}
			playsinline
			loop={overlay.preview.loop}
			muted={monitorMode || overlay.preview.muted || autoplayMutedFallback}
			onloadedmetadata={handleLoadedMetadata}
			onloadeddata={() => (videoFrameReady = true)}
			onplay={() => (videoEnded = false)}
			onended={() => (videoEnded = true)}
			onerror={() => (videoFailed = true)}
		></video>
		<canvas
			bind:this={blurCanvasEl}
			width="480"
			height="270"
			class="preview-blur-canvas"
			class:active={isBlurredShowcase && !audioTail}
			aria-hidden="true"
		></canvas>

		{#if !audioTail}
		<!-- Initial 0–20s Clean Preview Lower-Third, Bug & Commentary Plate -->
		{#if showCasters}
			<div class="preview-casters-plate" class:hud-exiting={isBlurredShowcase}>
				<CastersDock settings={overlay.casters} live={castersLive} scene="preview" variant="plate" />
			</div>
		{/if}
		{#if overlay.preview.showHud && selectedMap}
			<div class="preview-bug" class:hud-exiting={isBlurredShowcase}>
				<div class="bug-mark">
					<SabaMark alt="BSSC" />
				</div>
				<div class="bug-text">
					<span class="bug-short display">{overlay.tournamentShort}</span>
					<span class="bug-label">Map Preview</span>
				</div>
			</div>

			<div class="lower-third" class:hud-exiting={isBlurredShowcase}>
				<div class="lt-cover">
					{#if selectedMap.coverUrl}
						<img src={selectedMap.coverUrl} alt={selectedMap.songName} />
					{/if}
				</div>
				<div class="lt-body">
					<div class="lt-top">
						<span class="lt-diff">{formatDifficulty(selectedMap.difficulty)}</span>
						{#if selectedMap.modifiers && selectedMap.modifiers.length > 0}
							<span class="lt-mod tabular">{selectedMap.modifiers.join(' + ')}</span>
						{/if}
						<span class="lt-key tabular">!bsr {selectedMap.key}</span>
						{#if pickedByName}
							<span class="lt-picked">{pickedByName}</span>
						{/if}
					</div>
					<h2 class="lt-title display">{selectedMap.songName}</h2>
					<div class="lt-sub">
						<span>{selectedMap.songAuthorName}</span>
						<span class="lt-sep">/</span>
						<span>Mapped by {selectedMap.levelAuthorName}</span>
					</div>
					<div class="lt-stats tabular">
						<span>{Math.round(Number(selectedMap.bpm) || 0)} BPM</span>
						<span>{formatAcc(selectedMap.nps)} NPS</span>
					</div>
				</div>
			</div>
		{/if}

		<!-- Post-20s Blurred Showcase: Map on Left, Player vs Player on Right -->
		{#if isBlurredShowcase}
			<div class="showcase-layer">
				<!-- LEFT: MAP CARD -->
				{#if selectedMap}
					<article class="showcase-map">
						<div class="smap-header">
							<span class="smap-kicker display">Up Next</span>
							<div class="smap-badges">
								<span class="diff-pill">{formatDifficulty(selectedMap.difficulty)}</span>
								{#if selectedMap.modifiers && selectedMap.modifiers.length > 0}
									<span class="mod-pill tabular">{selectedMap.modifiers.join(' + ')}</span>
								{/if}
								<span class="key-pill tabular">!bsr {selectedMap.key}</span>
								{#if pickedByName}
									<span class="pick-pill">{pickedByName}</span>
								{/if}
								{#if protectedByName}
									<span class="prot-pill">{protectedByName}</span>
								{/if}
							</div>
						</div>

						<div class="smap-main">
							<div class="smap-cover">
								{#if selectedMap.coverUrl}
									<img src={selectedMap.coverUrl} alt={selectedMap.songName} />
								{/if}
							</div>
							<div class="smap-titles">
								<h1 class="smap-title display">{selectedMap.songName}</h1>
								{#if selectedMap.songSubName}
									<div class="smap-subname">{selectedMap.songSubName}</div>
								{/if}
								<div class="smap-artist">{selectedMap.songAuthorName}</div>
								<div class="smap-mapper">Mapped by <strong>{selectedMap.levelAuthorName}</strong></div>
							</div>
						</div>

						<div class="smap-metrics tabular">
							<div class="smetric">
								<span class="smetric-val display">{Math.round(Number(selectedMap.bpm) || 0)}</span>
								<span class="smetric-lbl">BPM</span>
							</div>
							<div class="smetric">
								<span class="smetric-val display">{formatAcc(selectedMap.nps)}</span>
								<span class="smetric-lbl">NPS</span>
							</div>
							<div class="smetric">
								<span class="smetric-val display">{formatDuration(selectedMap.duration)}</span>
								<span class="smetric-lbl">Length</span>
							</div>
						</div>

						{#if showCasters}
							<div class="smap-casters">
								<CastersDock settings={overlay.casters} live={castersLive} scene="preview" variant="bay" />
							</div>
						{/if}
					</article>
				{/if}

				{#snippet pvpPlayer(slot: 'p1' | 'p2', player: PlayerInfo)}
					<div class="pvp-player {slot}">
						<div class="pvp-edge {slot}-edge"></div>
						<div class="pvp-avatar">
							{#if player.avatarUrl}
								<img src={player.avatarUrl} alt={player.name} />
							{/if}
						</div>
						<div class="pvp-info">
							<div class="pvp-name-row">
								<span class="pvp-name display">{player.name}</span>
								<span class="country-chip">{player.country}</span>
							</div>
							<div class="pvp-stats tabular"><span>Seed #{player.seed}</span></div>
							<ScorePips
								{slot}
								score={player.score}
								{winsNeeded}
								playerName={player.name}
								fillDirection="ltr"
							/>
						</div>
					</div>
				{/snippet}

				<!-- RIGHT: PLAYER VS PLAYER -->
				<aside class="showcase-pvp">
					<div class="pvp-header">
						<div class="pvp-brand">
							<SabaMark alt="BSSC" />
							<span class="display">{overlay.tournamentShort}</span>
							<span class="pvp-round">{overlay.roundName}</span>
						</div>
						<div class="pvp-series display tabular">
							<span>{overlay.p1.score}</span>
							<span class="pvp-dash">—</span>
							<span>{overlay.p2.score}</span>
							<span class="pvp-bo">Bo{overlay.bestOf}</span>
						</div>
					</div>
					{@render pvpPlayer('p1', overlay.p1)}
					<div class="pvp-vs-bar">
						<span class="vs-line"></span>
						<span class="vs-badge display">VS</span>
						<span class="vs-line"></span>
					</div>
					{@render pvpPlayer('p2', overlay.p2)}
				</aside>
			</div>
		{/if}
		{/if}
	{:else if !audioTail}
		<!-- Strict pure black screen when no local .mp4 is present -->
		<div class="black-fallback" aria-label="No map preview video available"></div>
	{/if}
</section>

<style>
	.preview-scene {
		width: 1920px;
		height: 1080px;
		background: var(--bg-ground);
		position: relative;
		overflow: hidden;
	}

	.preview-scene.audio-tail {
		position: absolute;
		width: 0;
		height: 0;
		opacity: 0;
		pointer-events: none;
		z-index: -1;
	}

	.black-fallback {
		width: 100%;
		height: 100%;
		background: var(--bg-ground);
	}

	.preview-video {
		width: 1920px;
		height: 1080px;
		object-fit: cover;
		display: block;
		background: var(--bg-ground);
	}

	.preview-blur-canvas {
		position: absolute;
		inset: 0;
		width: 1920px;
		height: 1080px;
		opacity: 0;
		pointer-events: none;
		z-index: 1;
		background: var(--bg-ground);
		transition: opacity 900ms cubic-bezier(0.22, 1, 0.36, 1);
	}

	.preview-blur-canvas.active {
		opacity: 1;
	}

	/* === INITIAL LOWER-THIRD === */
	.preview-bug {
		position: absolute;
		top: 36px;
		right: 44px;
		z-index: 5;
		display: flex;
		align-items: stretch;
		background: var(--bg-ground);
		border: 2px solid #ffffff;
		animation: bugIn 520ms var(--ease-snap) both;
	}

	.preview-bug.hud-exiting {
		animation: bugOut 520ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
		pointer-events: none;
	}

	.preview-casters-plate {
		position: absolute;
		top: 36px;
		left: 44px;
		width: 390px;
		z-index: 6;
		animation: bugIn 520ms var(--ease-snap) both;
	}

	.preview-casters-plate.hud-exiting {
		animation: bugOut 520ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
		pointer-events: none;
	}

	.smap-casters {
		padding-top: 22px;
		border-top: 1.5px solid rgba(255, 255, 255, 0.22);
	}

	.bug-mark {
		width: 56px;
		background: #ffffff;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.bug-mark :global(img) {
		width: 36px;
		height: auto;
	}

	.bug-text {
		padding: 8px 18px;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 2px;
	}

	.bug-short {
		font-size: 16px;
		font-weight: 900;
		color: #ffffff;
		line-height: 1;
	}

	.bug-label {
		font-size: 13px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	.lower-third {
		position: absolute;
		left: 48px;
		z-index: 5;
		bottom: 44px;
		display: flex;
		align-items: stretch;
		background: var(--bg-ground);
		border: 2.5px solid #ffffff;
		max-width: 960px;
		animation: ltSlide 560ms var(--ease-snap) both;
	}

	.lower-third.hud-exiting {
		animation: ltOut 560ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
		pointer-events: none;
	}

	.lt-cover {
		width: 152px;
		height: 152px;
		flex-shrink: 0;
		border-right: 2px solid #ffffff;
		background: var(--bg-elevated);
	}

	.lt-cover img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.lt-body {
		padding: 16px 26px;
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		min-width: 440px;
	}

	.lt-top {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.lt-diff {
		background: #ffffff;
		color: #000000;
		font-size: 13px;
		font-weight: 700;
		padding: 3px 9px;
	}

	.lt-mod,
	.mod-pill {
		background: var(--bg-ground);
		color: #ffffff;
		border: 1.5px solid #ffffff;
		font-size: 13px;
		font-weight: 800;
		padding: 2px 9px;
		letter-spacing: 0.03em;
	}

	.lt-key {
		border: 1.5px solid rgba(255, 255, 255, 0.45);
		color: #ffffff;
		font-size: 13px;
		font-weight: 700;
		padding: 2px 8px;
	}

	.lt-picked {
		background: var(--accent-pick);
		color: #ffffff;
		font-size: 13px;
		font-weight: 700;
		padding: 3px 10px;
	}

	.lt-title {
		font-size: 28px;
		font-weight: 900;
		color: #ffffff;
		line-height: 1.15;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 720px;
	}

	.lt-sub {
		font-size: 16px;
		color: var(--ink-secondary);
		display: flex;
		gap: 10px;
	}

	.lt-sep {
		color: rgba(255, 255, 255, 0.3);
	}

	.lt-stats {
		display: flex;
		gap: 20px;
		font-size: 14px;
		font-weight: 600;
		color: var(--ink-muted);
	}

	/* === POST-20S BLURRED SPLIT SHOWCASE === */
	.showcase-layer {
		position: absolute;
		inset: 0;
		padding: 84px 86px;
		display: grid;
		grid-template-columns: 1.05fr 0.95fr;
		gap: 54px;
		align-items: center;
		z-index: 10;
		background: radial-gradient(circle at 50% 50%, rgba(0, 0, 0, 0.14) 0%, rgba(0, 0, 0, 0.52) 100%);
		animation: ovFadeIn 850ms ease-out both;
	}

	/* LEFT: MAP SHOWCASE */
	.showcase-map {
		background: rgba(0, 0, 0, 0.9);
		border: 3px solid #ffffff;
		padding: 40px;
		display: flex;
		flex-direction: column;
		gap: 32px;
		animation: showcaseLeftIn 880ms cubic-bezier(0.16, 1, 0.3, 1) 200ms both;
	}

	.smap-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		padding-bottom: 20px;
		border-bottom: 1.5px solid rgba(255, 255, 255, 0.24);
		animation: showcaseRiseIn 580ms cubic-bezier(0.16, 1, 0.3, 1) 420ms both;
	}

	.smap-kicker {
		background: #ffffff;
		color: #000000;
		font-size: 15px;
		font-weight: 900;
		padding: 6px 14px;
		letter-spacing: 0.04em;
	}

	.smap-badges {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
		justify-content: flex-end;
	}

	.diff-pill {
		background: #ffffff;
		color: #000000;
		font-size: 13px;
		font-weight: 700;
		padding: 4px 10px;
	}

	.key-pill {
		border: 1.5px solid rgba(255, 255, 255, 0.45);
		color: #ffffff;
		font-size: 13px;
		font-weight: 700;
		padding: 3px 9px;
	}

	.pick-pill {
		background: var(--accent-pick);
		color: #ffffff;
		font-size: 13px;
		font-weight: 700;
		padding: 4px 10px;
	}

	.prot-pill {
		border: 1.5px solid var(--accent-protect);
		color: var(--ink-protect);
		font-size: 13px;
		font-weight: 700;
		padding: 3px 9px;
	}

	.smap-main {
		display: grid;
		grid-template-columns: 290px 1fr;
		gap: 32px;
		align-items: center;
	}

	.smap-cover {
		width: 290px;
		height: 290px;
		border: 3px solid #ffffff;
		overflow: hidden;
		background: var(--bg-elevated);
		animation: showcaseCoverIn 680ms cubic-bezier(0.16, 1, 0.3, 1) 500ms both;
	}

	.smap-cover img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.smap-titles {
		display: flex;
		flex-direction: column;
		gap: 10px;
		min-width: 0;
		animation: showcaseRiseIn 620ms cubic-bezier(0.16, 1, 0.3, 1) 560ms both;
	}

	.smap-title {
		font-size: 38px;
		font-weight: 900;
		line-height: 1.1;
		color: #ffffff;
	}

	.smap-subname {
		font-size: 18px;
		color: var(--ink-muted);
	}

	.smap-artist {
		font-size: 24px;
		font-weight: 600;
		color: var(--ink-secondary);
		margin-top: 4px;
	}

	.smap-mapper {
		font-size: 17px;
		color: var(--ink-muted);
	}

	.smap-mapper strong {
		color: #ffffff;
		font-weight: 600;
	}

	.smap-metrics {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 16px;
		padding-top: 24px;
		border-top: 2px solid rgba(255, 255, 255, 0.22);
		animation: showcaseRiseIn 620ms cubic-bezier(0.16, 1, 0.3, 1) 680ms both;
	}

	.smetric {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.smetric-val {
		font-size: 30px;
		font-weight: 900;
		line-height: 1;
	}

	.smetric-lbl {
		font-size: 13px;
		color: var(--ink-muted);
	}

	/* RIGHT: PLAYER VS PLAYER */
	.showcase-pvp {
		background: rgba(0, 0, 0, 0.9);
		border: 3px solid #ffffff;
		display: flex;
		flex-direction: column;
		animation: showcaseRightIn 880ms cubic-bezier(0.16, 1, 0.3, 1) 340ms both;
	}

	.pvp-header {
		background: #ffffff;
		color: #000000;
		padding: 18px 28px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		animation: showcaseRiseIn 560ms cubic-bezier(0.16, 1, 0.3, 1) 520ms both;
	}

	.pvp-brand {
		display: flex;
		align-items: center;
		gap: 12px;
		font-size: 20px;
		font-weight: 900;
	}

	.pvp-brand :global(img) {
		height: 30px;
		width: auto;
	}

	.pvp-round {
		font-size: 14px;
		font-weight: 700;
		padding: 3px 10px;
		border: 1.5px solid #000000;
	}

	.pvp-series {
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: 34px;
		font-weight: 900;
		line-height: 1;
	}

	.pvp-dash {
		font-size: 22px;
		opacity: 0.4;
	}

	.pvp-bo {
		font-size: 13px;
		background: var(--bg-ground);
		color: #ffffff;
		padding: 4px 9px;
		margin-left: 6px;
	}

	.pvp-player {
		display: flex;
		align-items: center;
		gap: 24px;
		padding: 32px 32px 32px 0;
	}

	.pvp-player.p1 {
		animation: showcaseRiseIn 600ms cubic-bezier(0.16, 1, 0.3, 1) 620ms both;
	}

	.pvp-player.p2 {
		animation: showcaseRiseIn 600ms cubic-bezier(0.16, 1, 0.3, 1) 780ms both;
	}

	.pvp-edge {
		width: 12px;
		height: 146px;
		flex-shrink: 0;
	}

	.p1-edge {
		background: var(--accent-p1);
	}

	.p2-edge {
		background: var(--accent-p2);
	}

	.pvp-avatar {
		width: 136px;
		height: 136px;
		border: 3px solid #ffffff;
		overflow: hidden;
		flex-shrink: 0;
		background: var(--bg-elevated);
	}

	.pvp-avatar img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.pvp-info {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.pvp-name-row {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.pvp-name {
		font-size: 36px;
		font-weight: 900;
		line-height: 1.05;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.country-chip {
		border: 1.5px solid rgba(255, 255, 255, 0.5);
		color: #ffffff;
		font-size: 13px;
		font-weight: 700;
		padding: 3px 8px;
		flex-shrink: 0;
	}

	.pvp-stats {
		font-size: 16px;
		color: var(--ink-secondary);
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}

	.pvp-vs-bar {
		display: flex;
		align-items: center;
		gap: 18px;
		padding: 0 32px;
		animation: showcaseVsIn 540ms cubic-bezier(0.16, 1, 0.3, 1) 700ms both;
	}

	.vs-line {
		flex: 1;
		height: 2px;
		background: rgba(255, 255, 255, 0.24);
	}

	.vs-badge {
		background: #ffffff;
		color: #000000;
		font-size: 20px;
		font-weight: 900;
		padding: 6px 20px;
		letter-spacing: 0.08em;
	}

	/* Animations */

	@keyframes ltSlide {
		from {
			opacity: 0;
			transform: translateX(-36px);
		}
		to {
			opacity: 1;
			transform: translateX(0);
		}
	}

	@keyframes bugIn {
		from {
			opacity: 0;
			transform: translateY(-16px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@keyframes bugOut {
		from {
			opacity: 1;
			transform: translateY(0);
			visibility: visible;
		}
		to {
			opacity: 0;
			transform: translateY(-28px);
			visibility: hidden;
		}
	}

	@keyframes ltOut {
		from {
			opacity: 1;
			transform: translateX(0);
			visibility: visible;
		}
		to {
			opacity: 0;
			transform: translateX(-64px);
			visibility: hidden;
		}
	}

	@keyframes showcaseLeftIn {
		from {
			opacity: 0;
			transform: translateX(-84px) scale(0.96);
		}
		to {
			opacity: 1;
			transform: translateX(0) scale(1);
		}
	}

	@keyframes showcaseRightIn {
		from {
			opacity: 0;
			transform: translateX(84px) scale(0.96);
		}
		to {
			opacity: 1;
			transform: translateX(0) scale(1);
		}
	}

	@keyframes showcaseCoverIn {
		from {
			opacity: 0;
			transform: scale(0.9);
		}
		to {
			opacity: 1;
			transform: scale(1);
		}
	}

	@keyframes showcaseRiseIn {
		from {
			opacity: 0;
			transform: translateY(20px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@keyframes showcaseVsIn {
		from {
			opacity: 0;
			transform: scaleX(0.72);
		}
		to {
			opacity: 1;
			transform: scaleX(1);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.preview-bug.hud-exiting,
		.preview-casters-plate.hud-exiting,
		.lower-third.hud-exiting {
			opacity: 0;
			visibility: hidden;
		}
	}
</style>
