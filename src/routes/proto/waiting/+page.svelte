<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { createOverlaySync } from '$lib/client/sync.svelte';
	import {
		createDefaultProtoConfig,
		normalizeProtoConfig,
		resolveActiveLightshowQueue
	} from '$lib/proto/waiting/lightshowConfig';
	import PlaylistDrawer from '$lib/proto/waiting/PlaylistDrawer.svelte';
	import WaitingLightshowScene from '$lib/proto/waiting/WaitingLightshowScene.svelte';
	import type { LightshowProtoConfig } from '$lib/proto/waiting/types';
	import type { OverlayTheme } from '$lib/types';

	const sync = createOverlaySync('overlay');

	const hideControls = $derived(
		page.url.searchParams.get('controls') === '0' || page.url.searchParams.get('obs') === '1'
	);
	const queryTheme = $derived(page.url.searchParams.get('theme'));
	const activeTheme = $derived<OverlayTheme>(
		queryTheme === 'winter' || queryTheme === 'default' ? queryTheme : sync.state.theme
	);

	let config = $state<LightshowProtoConfig>(createDefaultProtoConfig());
	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	let pendingPuts = 0;
	let localRev = 0;

	const activeQueue = $derived(resolveActiveLightshowQueue(config, sync.state.maps));

	let scale = $state(1);
	const stageScaleStyle = $derived(
		Math.abs(scale - 1) < 0.001 ? '' : `transform: scale(${scale});`
	);

	function updateScale() {
		scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
	}

	function applyQueryOverrides(base: LightshowProtoConfig): LightshowProtoConfig {
		const next = { ...base };
		const qSource = page.url.searchParams.get('source');
		if (qSource === 'custom' || qSource === 'pool' || qSource === 'both') {
			next.source = qSource;
		}
		const qMode = page.url.searchParams.get('mode');
		if (qMode === 'order' || qMode === 'random') {
			next.playbackMode = qMode;
		}
		const qVol = page.url.searchParams.get('vol');
		if (qVol !== null) {
			const parsedVol = Number(qVol);
			if (Number.isFinite(parsedVol)) {
				next.masterVolume = Math.max(0, Math.min(1, parsedVol));
			}
		}
		return next;
	}

	async function pushConfigToServer(payload: LightshowProtoConfig, rev: number) {
		pendingPuts += 1;
		try {
			const res = await fetch('/api/proto/waiting/config', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});
			if (res.ok && rev === localRev && !saveTimer) {
				const saved = normalizeProtoConfig(await res.json());
				config = applyQueryOverrides(saved);
			}
		} catch {
			// Optimistic local state stays active on transient network errors
		} finally {
			pendingPuts = Math.max(0, pendingPuts - 1);
		}
	}

	function isVolumeOnlyChange(prev: LightshowProtoConfig, next: LightshowProtoConfig): boolean {
		return (
			prev.masterVolume !== next.masterVolume &&
			prev.source === next.source &&
			prev.playbackMode === next.playbackMode &&
			prev.loop === next.loop &&
			prev.useMapEnvironment === next.useMapEnvironment &&
			prev.reloadNonce === next.reloadNonce &&
			prev.customMaps === next.customMaps
		);
	}

	function handleConfigChange(next: LightshowProtoConfig) {
		const volumeOnly = isVolumeOnlyChange(config, next);
		config = next;
		const rev = ++localRev;

		if (saveTimer) {
			clearTimeout(saveTimer);
			saveTimer = undefined;
		}

		if (volumeOnly) {
			saveTimer = setTimeout(() => {
				saveTimer = undefined;
				void pushConfigToServer(config, rev);
			}, 120);
		} else {
			void pushConfigToServer(next, rev);
		}
	}

	function handleReload() {
		const next: LightshowProtoConfig = {
			...config,
			reloadNonce: (config.reloadNonce || 0) + 1
		};
		handleConfigChange(next);
	}

	onMount(() => {
		let disposed = false;

		void (async () => {
			try {
				const res = await fetch('/api/proto/waiting/config', { cache: 'no-store' });
				if (res.ok && !disposed && localRev === 0) {
					const loaded = normalizeProtoConfig(await res.json());
					config = applyQueryOverrides(loaded);
				}
			} catch {
				// Fall back to default config until SSE reconnects
			}
		})();

		const eventSource = new EventSource('/api/proto/waiting/events');
		const onServerConfig = (event: MessageEvent) => {
			if (disposed || saveTimer || pendingPuts > 0) return;
			try {
				const parsed = normalizeProtoConfig(JSON.parse(event.data));
				config = applyQueryOverrides(parsed);
			} catch {
				// Ignore malformed SSE payload
			}
		};
		eventSource.addEventListener('config', onServerConfig);

		sync.connect();
		updateScale();
		window.addEventListener('resize', updateScale);

		return () => {
			disposed = true;
			if (saveTimer) {
				clearTimeout(saveTimer);
				saveTimer = undefined;
			}
			eventSource.removeEventListener('config', onServerConfig);
			eventSource.close();
			window.removeEventListener('resize', updateScale);
			sync.destroy();
		};
	});
</script>

<svelte:head>
	<title>Waiting Screen Prototype · BSSC Overlay</title>
</svelte:head>

<div class="overlay-viewport">
	<div class="stage-root" data-theme={activeTheme} style={stageScaleStyle}>
		<WaitingLightshowScene
			state={sync.state}
			castersLive={sync.castersLive}
			queue={activeQueue}
			loop={config.loop}
			playbackMode={config.playbackMode}
			masterVolume={config.masterVolume}
			useMapEnvironment={config.useMapEnvironment}
			reloadNonce={config.reloadNonce}
		/>
	</div>
</div>

{#if !hideControls}
	<PlaylistDrawer
		{config}
		{activeQueue}
		poolCount={sync.state.maps.length}
		onchange={handleConfigChange}
		onreload={handleReload}
	/>
{/if}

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
</style>
