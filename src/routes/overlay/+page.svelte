<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { createOverlaySync } from '$lib/client/sync.svelte';
	import { resolvePreviewFile } from '$lib/previewMedia';
	import type { PreviewFileInfo, SceneId, TransitionStyle } from '$lib/types';
	import SceneTransition from '$lib/components/overlay/SceneTransition.svelte';
	import WaitingScene from '$lib/components/overlay/WaitingScene.svelte';
	import PicksBansScene from '$lib/components/overlay/PicksBansScene.svelte';
	import PreviewScene from '$lib/components/overlay/PreviewScene.svelte';
	import GameplayScene from '$lib/components/overlay/GameplayScene.svelte';
	import MapEndScene from '$lib/components/overlay/MapEndScene.svelte';
	import MatchEndScene from '$lib/components/overlay/MatchEndScene.svelte';
	import CastersScene from '$lib/components/overlay/CastersScene.svelte';
	import CastersCorner from '$lib/components/overlay/CastersCorner.svelte';
	import SpotifyCorner from '$lib/components/overlay/SpotifyCorner.svelte';
	import SideSelectAnimation from '$lib/components/overlay/SideSelectAnimation.svelte';
	import ReplayCallAnimation from '$lib/components/overlay/ReplayCallAnimation.svelte';
	import BreakTimeoutOverlay from '$lib/components/overlay/BreakTimeoutOverlay.svelte';

	const sync = createOverlaySync('overlay');

	const VALID_SCENES: SceneId[] = [
		'waiting',
		'picksbans',
		'preview',
		'gameplay',
		'mapend',
		'matchend',
		'casters'
	];
	const queryScene = page.url.searchParams.get('scene') as SceneId | null;
	const isMonitor = page.url.searchParams.get('monitor') === '1';
	const initialScene: SceneId =
		queryScene && VALID_SCENES.includes(queryScene) ? queryScene : sync.state.scene;

	let displayedScene = $state<SceneId>(initialScene);
	let lastHandledSeq = $state<number>(sync.state.sceneSeq);
	let baselineSynced = false;
	let transitionActive = $state(false);
	let transitionStyle = $state<TransitionStyle>('stinger');
	let transitionKey = $state(0);

	let swapTimer: ReturnType<typeof setTimeout> | null = null;
	let endTimer: ReturnType<typeof setTimeout> | null = null;

	// Hoisted preview file list so PreviewScene has zero fetch delay on switch
	// and the upcoming map preview can warm in browser cache ahead of time
	let availablePreviews = $state<PreviewFileInfo[]>([]);
	let previewsLoaded = $state(false);

	async function refreshPreviews() {
		try {
			const res = await fetch('/api/previews');
			if (res.ok) {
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
		if (isMonitor || displayedScene === 'preview') return null;
		return resolvePreviewFile(sync.state, availablePreviews)?.url ?? null;
	});

	// Viewport auto-scaling for non-1080p browser previews (native 1:1 with no transform inside 1920x1080 OBS source)
	let scale = $state(1);
	const stageScaleStyle = $derived(
		Math.abs(scale - 1) < 0.001 ? '' : `transform: scale(${scale});`
	);

	function updateScale() {
		const sw = window.innerWidth / 1920;
		const sh = window.innerHeight / 1080;
		scale = Math.min(sw, sh);
	}

	function runTransition(targetScene: SceneId, style: TransitionStyle) {
		if (swapTimer) clearTimeout(swapTimer);
		if (endTimer) clearTimeout(endTimer);

		const prefersReducedMotion =
			typeof window !== 'undefined' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches;

		if (style === 'cut' || prefersReducedMotion) {
			transitionActive = false;
			displayedScene = targetScene;
			return;
		}

		transitionStyle = style;
		transitionKey += 1;
		transitionActive = true;

		const swapAtMs = style === 'shutter' ? 520 : 700;
		const endAtMs = style === 'shutter' ? 1120 : 1520;

		swapTimer = setTimeout(() => {
			displayedScene = targetScene;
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

		// Run live transition whenever sceneSeq increments/changes after baseline
		if (nextSeq !== lastHandledSeq) {
			lastHandledSeq = nextSeq;
			runTransition(nextScene, nextTransition);
		} else if (!queryScene && displayedScene !== nextScene && !transitionActive) {
			displayedScene = nextScene;
		}
	});

	onMount(() => {
		sync.connect();
		updateScale();
		window.addEventListener('resize', updateScale);
		refreshPreviews();
		const pollPreviews = setInterval(refreshPreviews, 8000);

		return () => {
			clearInterval(pollPreviews);
			window.removeEventListener('resize', updateScale);
			if (swapTimer) clearTimeout(swapTimer);
			if (endTimer) clearTimeout(endTimer);
			sync.destroy();
		};
	});
</script>

<div class="overlay-viewport">
	<div class="stage-root" style={stageScaleStyle}>
		{#if displayedScene === 'waiting'}
			<WaitingScene state={sync.state} />
		{:else if displayedScene === 'picksbans'}
			<PicksBansScene state={sync.state} />
		{:else if displayedScene === 'preview'}
			<PreviewScene
				state={sync.state}
				monitorMode={isMonitor}
				availableFiles={availablePreviews}
				filesLoaded={previewsLoaded}
			/>
		{:else if displayedScene === 'gameplay'}
			<GameplayScene state={sync.state} monitorMode={isMonitor} />
		{:else if displayedScene === 'mapend'}
			<MapEndScene state={sync.state} />
		{:else if displayedScene === 'matchend'}
			<MatchEndScene state={sync.state} />
		{:else if displayedScene === 'casters'}
			<CastersScene state={sync.state} live={sync.castersLive} />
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

		<BreakTimeoutOverlay timeout={sync.state.breakTimeout} />

		<CastersCorner settings={sync.state.casters} live={sync.castersLive} scene={displayedScene} />
		<SpotifyCorner settings={sync.state.spotify} live={sync.spotifyLive} scene={displayedScene} />

		<SideSelectAnimation event={sync.state.lastSideSelectEvent} />
		<ReplayCallAnimation event={sync.state.lastReplayCallEvent} />
		<SceneTransition active={transitionActive} style={transitionStyle} keySeq={transitionKey} />
	</div>
</div>

<style>
	.overlay-viewport {
		width: 100vw;
		height: 100vh;
		background: #000000;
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
		background: #000000;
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
