<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { computeFadeGain } from '$lib/overlayLogic';
	import {
		CHROVIEWER_ORIGIN,
		buildChroViewerLightshowUrl,
		parseLightshowSongMessage
	} from '$lib/waiting/lightshowConfig';
	import type {
		LightshowMapEntry,
		LightshowNowPlaying,
		LightshowPlaybackMode
	} from '$lib/waiting/types';

	let {
		entries,
		loop = true,
		playbackMode = 'order',
		masterVolume = 0.75,
		useMapEnvironment = true,
		reloadNonce = 0,
		monitorMode = false,
		fadeOutMs = 0,
		onnowplaying
	}: {
		entries: readonly LightshowMapEntry[];
		loop?: boolean;
		playbackMode?: LightshowPlaybackMode;
		masterVolume?: number;
		useMapEnvironment?: boolean;
		reloadNonce?: number;
		monitorMode?: boolean;
		fadeOutMs?: number;
		onnowplaying?: (song: LightshowNowPlaying | null) => void;
	} = $props();

	let iframeEl = $state<HTMLIFrameElement>();
	let iframeLoaded = $state(false);
	let nowPlaying = $state<LightshowNowPlaying | null>(null);
	let lastPostedVolume = -1;

	const effectiveVolume = $derived(
		monitorMode ? 0 : Number.isFinite(masterVolume) ? Math.max(0, Math.min(1, masterVolume)) : 0.75
	);

	const structuralSignature = $derived.by(() => {
		const mapPart = entries
			.map(
				(e) =>
					`${e.reference}:${e.key}:${e.hash}:${e.characteristic}:${e.difficulty}:${e.durationSeconds}`
			)
			.join('|');
		return `${loop ? 1 : 0}:${playbackMode}:${reloadNonce}:${monitorMode ? 1 : 0}#${mapPart}`;
	});

	const viewerUrl = $derived.by(() => {
		structuralSignature;
		return untrack(() =>
			buildChroViewerLightshowUrl(entries, {
				loop,
				playbackMode,
				masterVolume: effectiveVolume,
				useMapEnvironment,
				reloadNonce
			})
		);
	});

	function pushViewerSettings(volumeOverride?: number) {
		const win = iframeEl?.contentWindow;
		if (!win || !iframeLoaded) return;
		const vol =
			volumeOverride !== undefined
				? Math.max(0, Math.min(1, volumeOverride))
				: effectiveVolume;
		lastPostedVolume = vol;
		win.postMessage(
			{
				type: 'beatkhana:viewer-settings',
				masterVolume: vol,
				songVolume: vol,
				hitsoundVolume: 0,
				lights: 'full-lightshow',
				settings: {
					useMapEnvironment: Boolean(useMapEnvironment)
				}
			},
			CHROVIEWER_ORIGIN
		);
	}

	$effect(() => {
		// Reset loaded state & clear stale song info whenever viewerUrl changes
		viewerUrl;
		iframeLoaded = false;
		lastPostedVolume = -1;
		nowPlaying = null;
		onnowplaying?.(null);
	});

	$effect(() => {
		// Push smooth live volume / environment adjustments without reloading iframe;
		// the transition fade-out below takes priority while leaving Waiting.
		effectiveVolume;
		useMapEnvironment;
		if (fadeOutMs > 0) return;
		if (iframeLoaded) {
			pushViewerSettings();
		}
	});

	// Smooth perceptual (quadratic ease-out) audio fade-out when transitioning away from Waiting
	$effect(() => {
		const durationMs = fadeOutMs;
		const loaded = iframeLoaded;
		const startVol = untrack(() => (lastPostedVolume >= 0 ? lastPostedVolume : effectiveVolume));
		if (durationMs <= 0 || !loaded || monitorMode || startVol <= 0) return;

		const startedAt = performance.now();
		let rafId = 0;
		let lastSent = startVol;

		const step = (now: number) => {
			const gain = computeFadeGain(now - startedAt, durationMs);
			const nextVol = Math.max(0, Math.min(1, startVol * gain));
			if (nextVol === 0 || Math.abs(nextVol - lastSent) >= 0.005) {
				lastSent = nextVol;
				pushViewerSettings(nextVol);
			}
			if (gain > 0) {
				rafId = requestAnimationFrame(step);
			} else if (lastSent !== 0) {
				lastSent = 0;
				pushViewerSettings(0);
			}
		};

		rafId = requestAnimationFrame(step);
		return () => {
			if (rafId) cancelAnimationFrame(rafId);
		};
	});

	onMount(() => {
		function handleMessage(event: MessageEvent) {
			if (event.origin !== CHROVIEWER_ORIGIN || event.source !== iframeEl?.contentWindow) return;
			const data = event.data;
			if (!data || typeof data !== 'object' || Array.isArray(data)) return;
			if ((data as Record<string, unknown>).type !== 'beatkhana:lightshow-current-song') return;
			const parsed = parseLightshowSongMessage(data, entries);
			nowPlaying = parsed;
			onnowplaying?.(parsed);
		}

		window.addEventListener('message', handleMessage);
		return () => {
			window.removeEventListener('message', handleMessage);
		};
	});

	function handleIframeLoad() {
		iframeLoaded = true;
		if (fadeOutMs <= 0) {
			pushViewerSettings();
		}
	}
</script>

<div class="lightshow-stage">
	{#if viewerUrl}
		{#key structuralSignature}
			<iframe
				bind:this={iframeEl}
				class="chroviewer-frame"
				src={viewerUrl}
				title="ChroViewer Zen Lightshow"
				allow="autoplay"
				onload={handleIframeLoad}
			></iframe>
		{/key}

		{#if !iframeLoaded || !nowPlaying}
			<div class="stage-status-banner" aria-live="polite">
				<span class="status-dot"></span>
				<span class="status-text">
					{iframeLoaded ? 'Preparing map lightshow...' : 'Loading ChroViewer...'}
				</span>
			</div>
		{/if}
	{:else}
		<div class="empty-stage">
			<div class="empty-card">
				<span class="empty-kicker display">Zen Lightshow</span>
				<h2 class="empty-title display">No maps queued</h2>
				<p class="empty-copy">
					Add BeatSaver map keys in <strong>Control Desk → Waiting Screen</strong>, or switch the
					queue source to <strong>Current Map Pool</strong>.
				</p>
			</div>
		</div>
	{/if}
</div>

<style>
	.lightshow-stage {
		position: relative;
		width: 100%;
		height: 100%;
		background: var(--bg-ground);
		overflow: hidden;
	}

	.chroviewer-frame {
		width: 100%;
		height: 100%;
		border: 0;
		display: block;
		background: #000000;
	}

	.stage-status-banner {
		position: absolute;
		bottom: 20px;
		left: 24px;
		z-index: 3;
		display: inline-flex;
		align-items: center;
		gap: 10px;
		padding: 8px 14px;
		background: var(--bg-plate);
		border: 1.5px solid var(--line-bold);
		color: var(--ink-secondary);
		font-size: 13px;
		font-weight: 600;
		pointer-events: none;
	}

	.status-dot {
		width: 8px;
		height: 8px;
		background: var(--ink-primary);
		animation: pulseDot 1.4s ease-in-out infinite;
	}

	@keyframes pulseDot {
		0%,
		100% {
			opacity: 0.35;
		}
		50% {
			opacity: 1;
		}
	}

	.empty-stage {
		width: 100%;
		height: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 40px;
		background:
			linear-gradient(to right, var(--line-subtle) 1px, transparent 1px),
			linear-gradient(to bottom, var(--line-subtle) 1px, transparent 1px),
			var(--bg-ground);
		background-size: 64px 64px;
	}

	.empty-card {
		max-width: 540px;
		padding: 32px 36px;
		background: var(--bg-plate);
		border: 2px solid var(--line-strong);
		box-shadow: 10px 10px 0 var(--bg-elevated);
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.empty-kicker {
		align-self: flex-start;
		padding: 4px 10px;
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		font-size: 12px;
		font-weight: 900;
		letter-spacing: 0.04em;
	}

	.empty-title {
		font-size: 32px;
		font-weight: 900;
		color: var(--ink-primary);
		line-height: 1.1;
	}

	.empty-copy {
		font-size: 16px;
		line-height: 1.5;
		color: var(--ink-secondary);
	}

	.empty-copy strong {
		color: var(--ink-primary);
	}
</style>
