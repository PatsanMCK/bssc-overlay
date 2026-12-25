<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { page } from '$app/state';
	import { createOverlaySync } from '$lib/client/sync.svelte';
	import { prefersReducedMotion } from '$lib/format';
	import { resolvePreviewFile } from '$lib/previewMedia';
	import { VALID_SCENES_LIST } from '$lib/stateNormalize';
	import type { OverlayTheme, PreviewFileInfo, SceneId, TransitionStyle } from '$lib/types';
	import SceneTransition from '$lib/components/overlay/SceneTransition.svelte';
	import WinterAtmosphere from '$lib/components/overlay/WinterAtmosphere.svelte';
	import WaitingScene from '$lib/components/overlay/WaitingScene.svelte';
	import PicksBansScene from '$lib/components/overlay/PicksBansScene.svelte';
	import PreviewScene from '$lib/components/overlay/PreviewScene.svelte';
	import GameplayScene from '$lib/components/overlay/GameplayScene.svelte';
	import MapEndScene from '$lib/components/overlay/MapEndScene.svelte';
	import MatchEndScene from '$lib/components/overlay/MatchEndScene.svelte';
	import CastersScene from '$lib/components/overlay/CastersScene.svelte';
	import SpotifyCorner from '$lib/components/overlay/SpotifyCorner.svelte';
	import SideSelectAnimation from '$lib/components/overlay/SideSelectAnimation.svelte';
	import ReplayCallAnimation from '$lib/components/overlay/ReplayCallAnimation.svelte';
	import BreakTimeoutOverlay from '$lib/components/overlay/BreakTimeoutOverlay.svelte';

	const sync = createOverlaySync('overlay');

	const queryScene = page.url.searchParams.get('scene') as SceneId | null;
	const queryTheme = page.url.searchParams.get('theme');
	const isMonitor = page.url.searchParams.get('monitor') === '1';
	const activeTheme = $derived<OverlayTheme>(
		queryTheme === 'winter' || queryTheme === 'default' ? queryTheme : sync.state.theme
	);
	const isWinter = $derived(activeTheme === 'winter');
	const initialScene: SceneId =
		queryScene && VALID_SCENES_LIST.includes(queryScene) ? queryScene : sync.state.scene;

	let displayedScene = $state<SceneId>(initialScene);
	let lastHandledSeq = sync.state.sceneSeq;
	let baselineSynced = false;
	let transitionActive = $state(false);
	let transitionStyle = $state<TransitionStyle>('stinger');
	let transitionKey = $state(0);
	let previewFadeOutMs = $state(0);
	let previewAudioTail = $state(false);
	let waitingFadeOutMs = $state(0);
	let waitingAudioTail = $state(false);

	let swapTimer: ReturnType<typeof setTimeout> | null = null;
	let endTimer: ReturnType<typeof setTimeout> | null = null;
	let audioTailTimer: ReturnType<typeof setTimeout> | null = null;
	let waitingAudioTailTimer: ReturnType<typeof setTimeout> | null = null;

	// Hoisted preview file list so PreviewScene has zero fetch delay on switch
	// and the upcoming map preview can warm in browser cache ahead of time
	let availablePreviews = $state<PreviewFileInfo[]>([]);
	let previewsLoaded = $state(false);
	let lastPreviewsEtag = '';

	async function refreshPreviews() {
		try {
			const res = await fetch('/api/previews', {
				headers: lastPreviewsEtag ? { 'If-None-Match': lastPreviewsEtag } : undefined
			});
			if (res.status === 304) return;
			if (res.ok) {
				lastPreviewsEtag = res.headers.get('etag') ?? '';
				const data = await res.json();
				const next: PreviewFileInfo[] = Array.isArray(data.files) ? data.files : [];
				const prevSig = availablePreviews.map((f) => `${f.filename}:${f.url}:${f.sizeBytes}`).join('|');
				const nextSig = next.map((f) => `${f.filename}:${f.url}:${f.sizeBytes}`).join('|');
				if (prevSig !== nextSig) {
					availablePreviews = next;
				}
			}
		} catch {
			// Preserve last known file list across transient poll errors
		} finally {
			previewsLoaded = true;
		}
	}

	const preloadPreviewUrl = $derived.by(() => {
		if (isMonitor || displayedScene === 'preview' || displayedScene === 'gameplay') return null;
		return resolvePreviewFile(sync.state, availablePreviews)?.url ?? null;
	});

	// Viewport auto-scaling for non-1080p browser previews (native 1:1 with no transform inside 1920x1080 OBS source)
	let scale = $state(1);
	const stageScaleStyle = $derived(
		Math.abs(scale - 1) < 0.001 ? '' : `transform: scale(${scale});`
	);

	function updateScale() {
		scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
	}

	function clearPreviewFade() {
		if (audioTailTimer) {
			clearTimeout(audioTailTimer);
			audioTailTimer = null;
		}
		previewFadeOutMs = 0;
		previewAudioTail = false;
	}

	function clearWaitingFade() {
		if (waitingAudioTailTimer) {
			clearTimeout(waitingAudioTailTimer);
			waitingAudioTailTimer = null;
		}
		waitingFadeOutMs = 0;
		waitingAudioTail = false;
	}

	function runTransition(targetScene: SceneId, style: TransitionStyle) {
		if (swapTimer) clearTimeout(swapTimer);
		if (endTimer) clearTimeout(endTimer);

		const leavingPreview = displayedScene === 'preview' && targetScene !== 'preview';
		const leavingWaiting = displayedScene === 'waiting' && targetScene !== 'waiting';
		if (targetScene === 'preview') {
			clearPreviewFade();
		}
		if (targetScene === 'waiting') {
			clearWaitingFade();
		}

		if (style === 'cut' || prefersReducedMotion()) {
			transitionActive = false;
			if (leavingPreview && !isMonitor) {
				const tailMs = 450;
				previewFadeOutMs = tailMs;
				previewAudioTail = true;
				if (audioTailTimer) clearTimeout(audioTailTimer);
				audioTailTimer = setTimeout(() => {
					previewAudioTail = false;
					previewFadeOutMs = 0;
					audioTailTimer = null;
				}, tailMs + 40);
			}
			if (leavingWaiting && !isMonitor) {
				const tailMs = 450;
				waitingFadeOutMs = tailMs;
				waitingAudioTail = true;
				if (waitingAudioTailTimer) clearTimeout(waitingAudioTailTimer);
				waitingAudioTailTimer = setTimeout(() => {
					waitingAudioTail = false;
					waitingFadeOutMs = 0;
					waitingAudioTailTimer = null;
				}, tailMs + 40);
			}
			displayedScene = targetScene;
			return;
		}

		transitionStyle = style;
		transitionKey += 1;
		transitionActive = true;

		const swapAtMs = style === 'shutter' ? 520 : 700;
		const endAtMs = style === 'shutter' ? 1120 : 1520;

		if (leavingPreview && !isMonitor) {
			previewFadeOutMs = Math.max(120, swapAtMs - 30);
			previewAudioTail = false;
		}
		if (leavingWaiting && !isMonitor) {
			waitingFadeOutMs = Math.max(120, swapAtMs - 30);
			waitingAudioTail = false;
		}

		swapTimer = setTimeout(() => {
			displayedScene = targetScene;
			if (leavingPreview) {
				previewFadeOutMs = 0;
			}
			if (leavingWaiting) {
				waitingFadeOutMs = 0;
			}
		}, swapAtMs);

		endTimer = setTimeout(() => {
			transitionActive = false;
		}, endAtMs);
	}

	// React whenever state.scene or state.sceneSeq updates over WebSocket
	$effect(() => {
		const isSynced = sync.synced;
		const nextScene = sync.state.scene;
		const nextSeq = sync.state.sceneSeq;
		const nextTransition = sync.state.transition;

		// Establish baseline on initial WebSocket handshake so ?scene= preview isn't clobbered
		// and OBS browser source reloads land directly on the active scene without a boot stinger
		if (!baselineSynced) {
			if (isSynced) {
				baselineSynced = true;
				lastHandledSeq = nextSeq;
				if (!queryScene) {
					displayedScene = nextScene;
				}
			}
			return;
		}

		// Run live transition when sceneSeq increments; snap on backward reset without stale transition
		if (nextSeq > lastHandledSeq) {
			lastHandledSeq = nextSeq;
			untrack(() => runTransition(nextScene, nextTransition));
		} else if (nextSeq < lastHandledSeq) {
			lastHandledSeq = nextSeq;
			if (!queryScene && !transitionActive) {
				displayedScene = nextScene;
			}
		} else if (!queryScene && displayedScene !== nextScene && !transitionActive) {
			displayedScene = nextScene;
		}
	});

	onMount(() => {
		sync.connect();
		updateScale();
		window.addEventListener('resize', updateScale);
		refreshPreviews();
		const pollPreviews = isMonitor
			? null
			: setInterval(() => {
					if (displayedScene !== 'gameplay') refreshPreviews();
				}, 8000);

		return () => {
			if (pollPreviews) clearInterval(pollPreviews);
			window.removeEventListener('resize', updateScale);
			if (swapTimer) clearTimeout(swapTimer);
			if (endTimer) clearTimeout(endTimer);
			if (audioTailTimer) clearTimeout(audioTailTimer);
			if (waitingAudioTailTimer) clearTimeout(waitingAudioTailTimer);
			sync.destroy();
		};
	});
</script>

<div class="overlay-viewport">
	<div class="stage-root" data-theme={activeTheme} style={stageScaleStyle}>
		{#if displayedScene === 'picksbans'}
			<PicksBansScene state={sync.state} castersLive={sync.castersLive} synced={sync.synced} />
		{:else if displayedScene === 'gameplay'}
			<GameplayScene state={sync.state} castersLive={sync.castersLive} monitorMode={isMonitor} />
		{:else if displayedScene === 'mapend'}
			<MapEndScene state={sync.state} castersLive={sync.castersLive} />
		{:else if displayedScene === 'matchend'}
			<MatchEndScene state={sync.state} castersLive={sync.castersLive} />
		{:else if displayedScene === 'casters'}
			<CastersScene state={sync.state} live={sync.castersLive} />
		{/if}

		{#if displayedScene === 'waiting' || waitingAudioTail}
			<WaitingScene
				state={sync.state}
				castersLive={sync.castersLive}
				monitorMode={isMonitor}
				fadeOutMs={waitingFadeOutMs}
				audioTail={displayedScene !== 'waiting' && waitingAudioTail}
			/>
		{/if}

		{#if displayedScene === 'preview' || previewAudioTail}
			<PreviewScene
				state={sync.state}
				castersLive={sync.castersLive}
				monitorMode={isMonitor}
				availableFiles={availablePreviews}
				filesLoaded={previewsLoaded}
				fadeOutMs={previewFadeOutMs}
				audioTail={displayedScene !== 'preview' && previewAudioTail}
			/>
		{/if}

		{#if preloadPreviewUrl}
			<video
				class="preview-preloader"
				src={preloadPreviewUrl}
				preload="auto"
				muted
				playsinline
				aria-hidden="true"
			></video>
		{/if}

		{#if isWinter}
			<WinterAtmosphere scene={displayedScene} monitorMode={isMonitor} />
		{/if}

		<BreakTimeoutOverlay timeout={sync.state.breakTimeout} />

		<SpotifyCorner settings={sync.state.spotify} live={sync.spotifyLive} scene={displayedScene} />

		<SideSelectAnimation event={sync.state.lastSideSelectEvent} synced={sync.synced} />
		<ReplayCallAnimation event={sync.state.lastReplayCallEvent} synced={sync.synced} />
		<SceneTransition active={transitionActive} style={transitionStyle} keySeq={transitionKey} />
	</div>
</div>

<style>
	.overlay-viewport {
		width: 100vw;
		height: 100vh;
		background: var(--bg-ground);
		overflow: hidden;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.stage-root {
		width: 1920px;
		height: 1080px;
		position: relative;
		overflow: hidden;
		background: var(--bg-ground);
		transform-origin: center center;
		flex-shrink: 0;
	}

	.preview-preloader {
		position: absolute;
		left: -9999px;
		width: 1px;
		height: 1px;
		opacity: 0;
		pointer-events: none;
	}
</style>
