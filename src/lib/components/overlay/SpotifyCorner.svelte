<script lang="ts">
	import { getCornerAlignMode, getCornerPositionStyle } from '$lib/cornerLayout';
	import { formatDurationMs as formatTime } from '$lib/format';
	import {
		SAMPLE_SPOTIFY_TRACK,
		extractCoverAccentColor,
		resolveSpotifyCornerLayout
	} from '$lib/spotify';
	import type { SceneId, SpotifyNowPlayingLive, SpotifyOverlaySettings } from '$lib/types';

	let {
		settings,
		live,
		scene
	}: {
		settings: SpotifyOverlaySettings;
		live: SpotifyNowPlayingLive;
		scene: SceneId;
	} = $props();

	let nowMs = $state(Date.now());
	let coverFailed = $state(false);
	let coverAccent = $state<string | null>(null);

	const isSample = $derived(Boolean(settings.previewSample) && !live.track);
	const activeTrack = $derived(isSample ? SAMPLE_SPOTIFY_TRACK : live.track);
	const showCover = $derived(
		Boolean(settings.showAlbumArt !== false && activeTrack?.albumArtUrl && !coverFailed)
	);
	const accentColor = $derived(showCover && coverAccent ? coverAccent : '#1db954');

	$effect(() => {
		activeTrack?.albumArtUrl;
		coverFailed = false;
	});

	const visible = $derived(
		Boolean(settings.cornerEnabled) &&
			Array.isArray(settings.cornerScenes) &&
			settings.cornerScenes.includes(scene) &&
			activeTrack !== null &&
			(activeTrack.isPlaying || !settings.hideWhenPaused || isSample)
	);

	$effect(() => {
		const coverUrl = visible && showCover ? activeTrack?.albumArtUrl || '' : '';
		if (!coverUrl) {
			coverAccent = null;
			return;
		}
		let cancelled = false;
		extractCoverAccentColor(coverUrl).then((color) => {
			if (!cancelled) coverAccent = color;
		});
		return () => {
			cancelled = true;
		};
	});

	$effect(() => {
		if (!visible || !activeTrack?.isPlaying || isSample) return;
		nowMs = Date.now();
		const timer = setInterval(() => {
			nowMs = Date.now();
		}, 1000);
		return () => clearInterval(timer);
	});

	const durationMs = $derived(Math.max(0, activeTrack?.durationMs ?? 0));
	const elapsedMs = $derived.by(() => {
		if (!activeTrack) return 0;
		if (!activeTrack.isPlaying || isSample) {
			return Math.min(durationMs, Math.max(0, activeTrack.progressMs));
		}
		const baseTime = live.clientReceivedAtMs ?? live.fetchedAtMs;
		const delta = baseTime > 0 ? Math.max(0, nowMs - baseTime) : 0;
		return Math.min(durationMs, Math.max(0, activeTrack.progressMs + delta));
	});

	const progressPct = $derived(
		durationMs > 0 ? Math.max(0, Math.min(100, (elapsedMs / durationMs) * 100)) : 0
	);

	const layout = $derived(resolveSpotifyCornerLayout(settings, scene));
	const alignMode = $derived(getCornerAlignMode(layout.position));
	const positionStyle = $derived(getCornerPositionStyle(layout));

	const SPOTIFY_PATH =
		'M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z';
</script>

{#if visible && activeTrack}
	<aside
		class="spotify-corner"
		class:align-center={alignMode === 'center'}
		class:align-right={alignMode === 'right'}
		style={positionStyle}
		aria-label="Spotify Now Playing"
	>
		<div class="corner-tag display">
			<svg class="winter-tag-snow" viewBox="0 0 110 12" preserveAspectRatio="none" aria-hidden="true">
				<path
					d="M0 7 C14 7 22 9.5 34 9 C48 8.5 62 10 78 9 C92 8.2 102 9.2 110 7.5 L110 5.5 L0 5.5 Z"
					fill="#9cd6ff"
				/>
				<path
					d="M0 6.5 C12 2.2 28 1.5 44 4.2 C58 6.4 72 1.8 90 2.4 C100 2.7 106 4.2 110 6.2 L110 7.2 C98 8.2 86 7 74 7.6 C58 8.4 44 6.8 28 7.5 C16 8 6 7 0 6.8 Z"
					fill="#f0f7ff"
				/>
			</svg>
			<span>Now Playing</span>
		</div>
		<div
			class="spotify-card"
			class:playing={activeTrack.isPlaying}
			style:--spotify-accent={accentColor}
		>
			<svg class="winter-snow-cap" viewBox="0 0 348 24" aria-hidden="true">
				<path
					d="M0 11.5 L348 11.5 L348 14.5 C345 14.8 344 20.5 341.5 20.5 C339 20.5 339 15.8 334 15.8 C318 15.8 304 18 286 17.5 C266 17 248 15 228 16.2 C206 17.5 186 18.2 162 16.4 C140 14.8 118 17.8 96 17.2 C76 16.6 58 14.8 38 16.4 C24 17.5 13 15.5 10 16.5 C8.5 17 8.5 20 6.2 20 C4 20 3.5 15.2 0 14.8 Z"
					fill="#9cd6ff"
				/>
				<path
					d="M0 11.5 C8 7.2 22 3 42 3 C66 3 84 7.5 108 7.5 C136 7.5 158 2.5 188 2.5 C218 2.5 238 6.5 262 6.5 C282 6.5 294 4 310 4 C326 4 339 7 348 11.2 L348 13.5 C340 13.8 332 14.4 320 14.2 C304 14 292 16 274 15.6 C256 15.2 242 13.4 222 14.4 C202 15.4 184 16 160 14.4 C138 13 118 15.6 96 15.2 C76 14.8 58 13.2 38 14.6 C22 15.8 10 13.8 0 13.5 Z"
					fill="#f0f7ff"
				/>
			</svg>
			<div class="spotify-art-box">
				{#if showCover}
					<img
						src={activeTrack.albumArtUrl}
						alt={activeTrack.title}
						class="spotify-cover"
						crossorigin="anonymous"
						onerror={() => (coverFailed = true)}
					/>
				{:else}
					<svg viewBox="0 0 24 24" class="spotify-svg" aria-hidden="true">
						<path d={SPOTIFY_PATH} />
					</svg>
				{/if}
			</div>
			<div class="track-body">
				<div class="track-title-row">
					<div class="track-title display">{activeTrack.title}</div>
					{#if showCover}
						<svg viewBox="0 0 24 24" class="spotify-inline-svg" aria-hidden="true">
							<path d={SPOTIFY_PATH} />
						</svg>
					{/if}
				</div>
				<div class="track-artist">{activeTrack.artists}</div>
				<div class="progress-wrap">
					<div class="progress-track">
						{#key activeTrack.id}
							<div class="progress-fill" style:transform={`scaleX(${progressPct / 100})`}></div>
						{/key}
					</div>
					<div class="progress-times tabular">
						<span>{formatTime(elapsedMs)}</span>
						<span>{formatTime(durationMs)}</span>
					</div>
				</div>
			</div>
			<span class="spotify-edge"></span>
		</div>
	</aside>
{/if}

<style>
	.spotify-corner {
		position: absolute;
		z-index: 45;
		display: flex;
		flex-direction: column;
		gap: 5px;
		pointer-events: none;
	}

	.corner-tag {
		position: relative;
		align-self: flex-start;
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		font-size: 11px;
		font-weight: 900;
		letter-spacing: 0.03em;
		padding: 2px 8px;
		line-height: 1.3;
	}

	.winter-tag-snow {
		display: none;
		position: absolute;
		top: -6px;
		left: -1px;
		width: calc(100% + 2px);
		height: 11px;
		pointer-events: none;
	}

	.spotify-corner.align-center .corner-tag {
		align-self: center;
	}

	.spotify-corner.align-right .corner-tag {
		align-self: flex-end;
	}

	.spotify-card {
		position: relative;
		width: 344px;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 8px 0 8px 12px;
		background: var(--bg-ground);
		border: 1.5px solid var(--line-mid);
		color: var(--ink-primary);
		transition:
			background 160ms var(--ease-snap),
			border-color 160ms var(--ease-snap);
	}

	.winter-snow-cap {
		display: none;
		position: absolute;
		top: -13px;
		left: -1.5px;
		width: calc(100% + 3px);
		height: 24px;
		pointer-events: none;
		z-index: 4;
	}

	.spotify-card.playing {
		border-color: var(--line-strong);
	}

	.spotify-edge {
		width: 4px;
		align-self: stretch;
		background: var(--line-mid);
		flex-shrink: 0;
		transition: background 260ms var(--ease-snap);
	}

	.spotify-card.playing .spotify-edge {
		background: var(--spotify-accent, #1db954);
	}

	.spotify-art-box {
		width: 48px;
		height: 48px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--bg-plate);
		border: 1px solid var(--line-subtle);
		overflow: hidden;
	}

	.spotify-cover {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.spotify-svg {
		width: 24px;
		height: 24px;
		fill: #1db954;
		display: block;
	}

	.track-body {
		min-width: 0;
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.track-title-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		min-width: 0;
	}

	.track-title {
		font-size: 13px;
		font-weight: 700;
		line-height: 1.2;
		color: var(--ink-primary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		letter-spacing: -0.01em;
		min-width: 0;
	}

	.spotify-inline-svg {
		width: 15px;
		height: 15px;
		fill: #1db954;
		flex-shrink: 0;
		display: block;
	}

	.track-artist {
		font-size: 12px;
		font-weight: 500;
		line-height: 1.2;
		color: var(--ink-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.progress-wrap {
		display: flex;
		flex-direction: column;
		gap: 3px;
		margin-top: 3px;
	}

	.progress-track {
		width: 100%;
		height: 3px;
		background: rgba(255, 255, 255, 0.16);
		overflow: hidden;
	}

	.progress-fill {
		width: 100%;
		height: 100%;
		transform-origin: left center;
		background: var(--spotify-accent, #1db954);
		transition:
			transform 500ms linear,
			background 260ms var(--ease-snap);
	}

	.progress-times {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 11.5px;
		font-weight: 600;
		line-height: 1;
		color: var(--ink-muted);
	}

	:global(.stage-root[data-theme='winter']) .spotify-corner {
		gap: 11px;
	}

	:global(.stage-root[data-theme='winter']) .winter-snow-cap,
	:global(.stage-root[data-theme='winter']) .winter-tag-snow {
		display: block;
	}
</style>
