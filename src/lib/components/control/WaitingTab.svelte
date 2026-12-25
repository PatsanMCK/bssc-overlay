<script lang="ts">
	import { onMount } from 'svelte';
	import { formatDifficulty, formatDuration } from '$lib/format';
	import {
		createDefaultWaitingLightshowConfig,
		normalizeBeatSaverMapToEntry,
		normalizeWaitingLightshowConfig,
		resolveActiveLightshowQueue
	} from '$lib/waiting/lightshowConfig';
	import type {
		LightshowPlaybackMode,
		LightshowPlaylistSource,
		WaitingLightshowConfig
	} from '$lib/waiting/types';
	import type { OverlayState, SceneId } from '$lib/types';
	import DebouncedInput from './DebouncedInput.svelte';

	let {
		overlay,
		cdMinutes = $bindable(),
		cdSeconds = $bindable(),
		cdTargetInput = $bindable(),
		onPatchDebounced,
		onSetScene,
		onSetCountdownDuration,
		onSetCountdownUntil,
		onToggleCountdown,
		onNotify,
		formatLocalMatchTime
	}: {
		overlay: OverlayState;
		cdMinutes: number;
		cdSeconds: number;
		cdTargetInput: string;
		onPatchDebounced: (key: string, fn: (d: OverlayState) => void, delayMs?: number) => void;
		onSetScene: (scene: SceneId) => void;
		onSetCountdownDuration: (totalSec: number, autoStart?: boolean) => void;
		onSetCountdownUntil: (targetMs: number, sourceLabel?: string) => void;
		onToggleCountdown: () => void;
		onNotify: (msg: string) => void;
		formatLocalMatchTime: (ms: number | null | undefined) => string;
	} = $props();

	let lsConfig = $state<WaitingLightshowConfig>(createDefaultWaitingLightshowConfig());
	let mapInput = $state('');
	let loadingMap = $state(false);
	let lookupError = $state('');
	let confirmClearPlaylist = $state(false);
	let confirmClearTimer: ReturnType<typeof setTimeout> | null = null;
	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	let pendingPuts = 0;
	let localRev = 0;

	const activeQueue = $derived(resolveActiveLightshowQueue(lsConfig, overlay.maps));

	const sources: Array<{ id: LightshowPlaylistSource; label: string }> = [
		{ id: 'pool', label: 'Current Map Pool' },
		{ id: 'custom', label: 'Custom Playlist' },
		{ id: 'both', label: 'Both' }
	];

	const modes: Array<{ id: LightshowPlaybackMode; label: string }> = [
		{ id: 'order', label: 'Order' },
		{ id: 'random', label: 'Shuffle' }
	];

	async function pushLightshowConfig(payload: WaitingLightshowConfig, rev: number) {
		pendingPuts += 1;
		try {
			const res = await fetch('/api/waiting/config', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});
			if (!res.ok) {
				const errData = await res.json().catch(() => null);
				onNotify(
					(errData && typeof errData.error === 'string' && errData.error) ||
						`Failed to save waiting lightshow config (HTTP ${res.status})`
				);
				if (rev === localRev && !saveTimer) {
					const fresh = await fetch('/api/waiting/config', { cache: 'no-store' }).catch(() => null);
					if (fresh?.ok && rev === localRev && !saveTimer) {
						lsConfig = normalizeWaitingLightshowConfig(await fresh.json());
					}
				}
				return;
			}
			if (rev === localRev && !saveTimer) {
				lsConfig = normalizeWaitingLightshowConfig(await res.json());
			}
		} catch {
			onNotify('Failed to save waiting lightshow config');
		} finally {
			pendingPuts = Math.max(0, pendingPuts - 1);
		}
	}

	function updateLightshow(patch: Partial<WaitingLightshowConfig>, debounceMs = 0) {
		const next: WaitingLightshowConfig = { ...lsConfig, ...patch };
		lsConfig = next;
		const rev = ++localRev;

		if (saveTimer) {
			clearTimeout(saveTimer);
			saveTimer = undefined;
		}

		if (debounceMs > 0) {
			saveTimer = setTimeout(() => {
				saveTimer = undefined;
				void pushLightshowConfig(lsConfig, rev);
			}, debounceMs);
		} else {
			void pushLightshowConfig(next, rev);
		}
	}

	function cleanMapReference(raw: string): string {
		return raw
			.trim()
			.replace(/^!bsr\s+/i, '')
			.replace(/^https?:\/\/beatsaver\.com\/maps\//i, '')
			.replace(/\/.*$/, '')
			.trim();
	}

	async function handleAddMap(event: SubmitEvent) {
		event.preventDefault();
		lookupError = '';
		const ref = cleanMapReference(mapInput);
		if (!ref) {
			lookupError = 'Enter a BeatSaver key (e.g. 25f) or 40-char hash.';
			return;
		}
		if (!/^[a-f0-9]{1,8}$/i.test(ref) && !/^[a-f0-9]{40}$/i.test(ref)) {
			lookupError = 'Expected a BeatSaver hex key or 40-char SHA1 hash.';
			return;
		}

		loadingMap = true;
		try {
			const res = await fetch(`/api/beatsaver/lookup/${encodeURIComponent(ref)}`);
			const data = await res.json().catch(() => null);
			if (!res.ok) {
				lookupError =
					(data && typeof data.error === 'string' && data.error) ||
					`Lookup failed (HTTP ${res.status})`;
				return;
			}

			const entry = normalizeBeatSaverMapToEntry(data);
			if (!entry) {
				lookupError = 'BeatSaver response did not include a playable map version.';
				return;
			}

			const dup = lsConfig.customMaps.some(
				(m) =>
					(entry.hash && m.hash.toLowerCase() === entry.hash.toLowerCase()) ||
					(entry.key && m.key.toLowerCase() === entry.key.toLowerCase())
			);
			if (dup) {
				lookupError = `Map ${entry.key || entry.reference} is already in your custom playlist.`;
				return;
			}

			updateLightshow({ customMaps: [...lsConfig.customMaps, entry] });
			mapInput = '';
			onNotify(`Added ${entry.name} to waiting lightshow`);
		} catch (err) {
			lookupError = err instanceof Error ? err.message : 'Failed to fetch map from BeatSaver.';
		} finally {
			loadingMap = false;
		}
	}

	function moveCustomMap(index: number, delta: -1 | 1) {
		const target = index + delta;
		if (target < 0 || target >= lsConfig.customMaps.length) return;
		const copy = [...lsConfig.customMaps];
		const [item] = copy.splice(index, 1);
		copy.splice(target, 0, item);
		updateLightshow({ customMaps: copy });
	}

	function removeCustomMap(index: number) {
		updateLightshow({
			customMaps: lsConfig.customMaps.filter((_, i) => i !== index)
		});
	}

	function resetConfirmClearPlaylist() {
		if (confirmClearTimer) {
			clearTimeout(confirmClearTimer);
			confirmClearTimer = null;
		}
		confirmClearPlaylist = false;
	}

	function clearCustomMaps() {
		if (!confirmClearPlaylist) {
			confirmClearPlaylist = true;
			confirmClearTimer = setTimeout(() => {
				confirmClearPlaylist = false;
				confirmClearTimer = null;
			}, 3500);
			return;
		}
		resetConfirmClearPlaylist();
		updateLightshow({ customMaps: [] });
	}

	function handleReloadLightshow() {
		updateLightshow({ reloadNonce: (lsConfig.reloadNonce || 0) + 1 });
		onNotify('Reloading waiting lightshow');
	}

	onMount(() => {
		let disposed = false;

		void (async () => {
			try {
				const res = await fetch('/api/waiting/config', { cache: 'no-store' });
				if (res.ok && !disposed && localRev === 0) {
					lsConfig = normalizeWaitingLightshowConfig(await res.json());
				}
			} catch {
				// Keep defaults until SSE reconnects
			}
		})();

		const eventSource = new EventSource('/api/waiting/events');
		const onServerConfig = (event: MessageEvent) => {
			if (disposed || saveTimer || pendingPuts > 0) return;
			try {
				lsConfig = normalizeWaitingLightshowConfig(JSON.parse(event.data));
			} catch {
				// Ignore malformed SSE payload
			}
		};
		eventSource.addEventListener('config', onServerConfig);

		return () => {
			disposed = true;
			resetConfirmClearPlaylist();
			if (saveTimer) {
				clearTimeout(saveTimer);
				saveTimer = undefined;
				void fetch('/api/waiting/config', {
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify($state.snapshot(lsConfig)),
					keepalive: true
				}).catch(() => {});
			}
			eventSource.removeEventListener('config', onServerConfig);
			eventSource.close();
		};
	});
</script>

<div class="panel">
	<div class="panel-head">
		<div>
			<h2 class="display">Waiting for Match</h2>
			<p class="muted">Control countdown timer, center headline, and ChroViewer lightshow queue.</p>
		</div>
		<button class="btn primary" onclick={() => onSetScene('waiting')}>Show Waiting Scene</button>
	</div>

	<div class="col-md">
		<div class="row-wrap">
			{#each [60, 180, 300, 600] as sec}
				<button class="btn" onclick={() => onSetCountdownDuration(sec)}>{sec / 60}:00</button>
			{/each}
			<button class="btn primary" onclick={onToggleCountdown}>
				{overlay.waiting.countdown.running ? 'Pause Timer' : 'Start Timer'}
			</button>
		</div>
		<div class="custom-cd">
			<label class="field">
				<span>Minutes</span>
				<input type="number" min="0" max="120" bind:value={cdMinutes} />
			</label>
			<label class="field">
				<span>Seconds</span>
				<input type="number" min="0" max="59" bind:value={cdSeconds} />
			</label>
			<button
				class="btn"
				onclick={() =>
					onSetCountdownDuration((Number(cdMinutes) || 0) * 60 + (Number(cdSeconds) || 0), false)}
			>
				Set Timer
			</button>
			<label class="field">
				<span>Target Clock Time</span>
				<input type="datetime-local" class="cd-datetime" bind:value={cdTargetInput} />
			</label>
			<button
				class="btn"
				onclick={() =>
					cdTargetInput
						? onSetCountdownUntil(Date.parse(cdTargetInput))
						: onNotify('Pick a target date & time first')}
			>
				Count Until Time
			</button>
		</div>
		{#if overlay.waiting.countdown.scheduledMatchTimeMs}
			{@const schedMs = overlay.waiting.countdown.scheduledMatchTimeMs}
			<div class="dyno-rolls-bar">
				<div class="row-wrap">
					<span class="field-label">Match Start Time</span>
					<strong class="tabular">{formatLocalMatchTime(schedMs)}</strong>
					{#if overlay.waiting.countdown.running && overlay.waiting.countdown.targetTimeMs === schedMs}
						<span class="mini-tag pick">Counting to start</span>
					{/if}
				</div>
				<button
					class="btn primary"
					onclick={() => onSetCountdownUntil(schedMs, 'Match Start')}
				>
					Count Until Match Start
				</button>
			</div>
		{/if}
	</div>

	<div class="grid-2">
		<label class="field">
			<span>Center Seal Headline</span>
			<DebouncedInput
				value={overlay.waiting.headline}
				oninputValue={(v) =>
					onPatchDebounced('w-head', (d) => {
						d.waiting.headline = v;
					})}
			/>
		</label>
		<label class="field">
			<span>Countdown Label</span>
			<DebouncedInput
				value={overlay.waiting.countdown.label}
				oninputValue={(v) =>
					onPatchDebounced('w-cdlbl', (d) => {
						d.waiting.countdown.label = v;
					})}
			/>
		</label>
	</div>

	<div class="sub-box">
		<div class="row-between">
			<div>
				<span class="field-label">Zen Lightshow Queue</span>
				<p class="muted tabular">
					Active queue: {activeQueue.length} maps ({overlay.maps.length} in current map pool)
				</p>
			</div>
			<button type="button" class="btn small" onclick={handleReloadLightshow}>
				Reload Lightshow
			</button>
		</div>

		<div class="grid-2">
			<div class="field">
				<span>Queue Source</span>
				<div class="row-wrap">
					{#each sources as src (src.id)}
						<button
							type="button"
							class="btn small"
							class:active-toggle={lsConfig.source === src.id}
							onclick={() => updateLightshow({ source: src.id })}
						>
							{src.label}
						</button>
					{/each}
				</div>
			</div>

			<div class="field">
				<span>Playback Mode</span>
				<div class="row-wrap">
					{#each modes as mode (mode.id)}
						<button
							type="button"
							class="btn small"
							class:active-toggle={lsConfig.playbackMode === mode.id}
							onclick={() => updateLightshow({ playbackMode: mode.id })}
						>
							{mode.label}
						</button>
					{/each}
				</div>
			</div>
		</div>

		<div class="grid-2">
			<label class="field">
				<span>Lightshow Volume ({Math.round(lsConfig.masterVolume * 100)}%)</span>
				<input
					type="range"
					class="ls-range"
					min="0"
					max="1"
					step="0.01"
					value={lsConfig.masterVolume}
					oninput={(e) =>
						updateLightshow({ masterVolume: Number((e.currentTarget as HTMLInputElement).value) }, 120)}
				/>
			</label>

			<div class="row-wrap ls-checks">
				<label class="check-field">
					<input
						type="checkbox"
						checked={lsConfig.loop}
						onchange={(e) => updateLightshow({ loop: (e.currentTarget as HTMLInputElement).checked })}
					/>
					<span>Loop queue</span>
				</label>
				<label class="check-field">
					<input
						type="checkbox"
						checked={lsConfig.useMapEnvironment}
						onchange={(e) =>
							updateLightshow({
								useMapEnvironment: (e.currentTarget as HTMLInputElement).checked
							})}
					/>
					<span>Use map environments</span>
				</label>
			</div>
		</div>

		<form class="field" onsubmit={handleAddMap}>
			<span>Add BeatSaver Map to Custom Playlist</span>
			<div class="lookup-row">
				<input
					type="text"
					placeholder="BeatSaver key (e.g. 25f), URL, or 40-char hash"
					bind:value={mapInput}
					disabled={loadingMap}
				/>
				<button type="submit" class="btn primary" disabled={loadingMap}>
					{loadingMap ? 'Adding...' : 'Add Map'}
				</button>
			</div>
			{#if lookupError}
				<span class="ls-error" role="alert">{lookupError}</span>
			{/if}
		</form>

		<div class="col-sm">
			<div class="row-between">
				<span class="field-label">Custom Playlist ({lsConfig.customMaps.length})</span>
				{#if lsConfig.customMaps.length > 0}
					<button
						type="button"
						class="btn small danger"
						onclick={clearCustomMaps}
						onblur={resetConfirmClearPlaylist}
					>
						{confirmClearPlaylist ? 'Confirm Clear Playlist?' : 'Clear Playlist'}
					</button>
				{/if}
			</div>

			{#if lsConfig.customMaps.length === 0}
				<div class="empty-box">
					No custom maps added yet. Add a BeatSaver key above, or keep Queue Source on
					<strong>Current Map Pool</strong>.
				</div>
			{:else}
				<ul class="ls-queue-list">
					{#each lsConfig.customMaps as entry, i (`${entry.reference}-${i}`)}
						<li class="ls-queue-item">
							<div class="ls-queue-meta">
								<strong class="trunc">{entry.name}</strong>
								<div class="row-wrap tabular">
									{#if entry.key}
										<span class="mini-tag">!bsr {entry.key}</span>
									{/if}
									<span class="mini-tag tb">{formatDifficulty(entry.difficulty)}</span>
									<span class="mini-tag">{entry.characteristic}</span>
									<span class="ls-time">{formatDuration(entry.durationSeconds)}</span>
								</div>
							</div>
							<div class="row-wrap">
								<button
									type="button"
									class="btn small"
									disabled={i === 0}
									onclick={() => moveCustomMap(i, -1)}
									aria-label="Move up"
								>
									↑
								</button>
								<button
									type="button"
									class="btn small"
									disabled={i === lsConfig.customMaps.length - 1}
									onclick={() => moveCustomMap(i, 1)}
									aria-label="Move down"
								>
									↓
								</button>
								<button
									type="button"
									class="btn small danger"
									onclick={() => removeCustomMap(i)}
									aria-label="Remove map"
								>
									×
								</button>
							</div>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</div>
</div>

<style>
	.ls-range {
		width: 100%;
		accent-color: var(--bg-invert);
		cursor: pointer;
	}

	.ls-checks {
		align-items: center;
		gap: 18px;
		padding-top: 20px;
	}

	.ls-error {
		font-size: 12px;
		font-weight: 600;
		color: var(--ink-danger);
	}

	.ls-queue-list {
		list-style: none;
		display: flex;
		flex-direction: column;
		gap: 6px;
		max-height: 280px;
		overflow-y: auto;
	}

	.ls-queue-item {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 10px 12px;
		background: var(--bg-ground);
		border: 1.5px solid var(--line-subtle);
	}

	.ls-queue-meta {
		display: flex;
		flex-direction: column;
		gap: 5px;
		min-width: 0;
		flex: 1;
	}

	.ls-time {
		font-size: 12px;
		color: var(--ink-muted);
	}
</style>
