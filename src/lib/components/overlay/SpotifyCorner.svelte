<script lang="ts">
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

	$effect(() => {
		const coverUrl = showCover ? activeTrack?.albumArtUrl || '' : '';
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

	const visible = $derived(
		Boolean(settings.cornerEnabled) &&
			Array.isArray(settings.cornerScenes) &&
			settings.cornerScenes.includes(scene) &&
			activeTrack !== null &&
			(activeTrack.isPlaying || !settings.hideWhenPaused || isSample)
	);

	$effect(() => {
		if (!visible || !activeTrack?.isPlaying || isSample) return;
		nowMs = Date.now();
		const timer = setInterval(() => {
			nowMs = Date.now();
		}, 250);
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

	function formatTime(ms: number): string {
		const totalSeconds = Math.max(0, Math.floor(ms / 1000));
		const mins = Math.floor(totalSeconds / 60);
		const secs = totalSeconds % 60;
		return `${mins}:${String(secs).padStart(2, '0')}`;
	}

	const layout = $derived(resolveSpotifyCornerLayout(settings, scene));
	const alignMode = $derived(
		layout.position.endsWith('-center')
			? 'center'
			: layout.position.endsWith('-right')
				? 'right'
				: 'left'
	);

	const positionStyle = $derived.by(() => {
		const isTop = layout.position.startsWith('top-');
		const vProp = isTop ? `top: ${layout.offsetY}px;` : `bottom: ${layout.offsetY}px;`;
		let hProp = '';
		if (alignMode === 'center') {
			hProp = `left: 50%; transform: translateX(calc(-50% + ${layout.offsetX}px));`;
		} else if (alignMode === 'right') {
			hProp = `right: ${layout.offsetX}px;`;
		} else {
			hProp = `left: ${layout.offsetX}px;`;
		}
		return `${vProp} ${hProp}`;
	});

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
		<div class="corner-tag display">NOW PLAYING</div>
		<div
			class="spotify-card"
			class:playing={activeTrack.isPlaying}
			style:--spotify-accent={accentColor}
		>
			<div class="spotify-art-box">
				{#if showCover}
					<img
						src={activeTrack.albumArtUrl}
						alt={activeTrack.title}
						class="spotify-cover"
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
						<div class="progress-fill" style:width={`${progressPct}%`}></div>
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
		align-self: flex-start;
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		font-size: 9px;
		font-weight: 900;
		letter-spacing: 0.08em;
		padding: 2px 7px;
		line-height: 1.3;
	}

	.spotify-corner.align-center .corner-tag {
		align-self: center;
	}

	.spotify-corner.align-right .corner-tag {
		align-self: flex-end;
	}

	.spotify-card {
		width: 344px;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 8px 0 8px 12px;
		background: #050505;
		border: 1.5px solid var(--line-mid);
		color: var(--ink-primary);
		transition:
			background 160ms var(--ease-snap),
			border-color 160ms var(--ease-snap);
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
		font-weight: 800;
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
		height: 100%;
		background: var(--spotify-accent, #1db954);
		transition:
			width 240ms linear,
			background 260ms var(--ease-snap);
	}

	.progress-times {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 10px;
		font-weight: 600;
		line-height: 1;
		color: var(--ink-muted);
	}

	@media (prefers-reduced-motion: reduce) {
		.spotify-card,
		.spotify-edge,
		.progress-fill {
			transition: none;
		}
	}
</style>
