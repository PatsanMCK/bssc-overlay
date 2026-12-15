<script lang="ts">
	import { formatDifficulty, formatDuration } from '$lib/format';
	import { normalizeBeatSaverMapToEntry } from './lightshowConfig';
	import type {
		LightshowMapEntry,
		LightshowPlaybackMode,
		LightshowPlaylistSource,
		LightshowProtoConfig
	} from './types';

	let {
		config,
		activeQueue,
		poolCount,
		onchange,
		onreload
	}: {
		config: LightshowProtoConfig;
		activeQueue: readonly LightshowMapEntry[];
		poolCount: number;
		onchange: (next: LightshowProtoConfig) => void;
		onreload: () => void;
	} = $props();

	let open = $state(false);
	let mapInput = $state('');
	let loadingMap = $state(false);
	let lookupError = $state('');
	let copiedObsUrl = $state(false);
	let copyTimer: ReturnType<typeof setTimeout> | undefined;

	function updateConfig(patch: Partial<LightshowProtoConfig>) {
		onchange({ ...config, ...patch });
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
			const res = await fetch(`/api/proto/beatsaver/${encodeURIComponent(ref)}`);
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

			const dup = config.customMaps.some(
				(m) =>
					(entry.hash && m.hash.toLowerCase() === entry.hash.toLowerCase()) ||
					(entry.key && m.key.toLowerCase() === entry.key.toLowerCase())
			);
			if (dup) {
				lookupError = `Map ${entry.key || entry.reference} is already in your custom playlist.`;
				return;
			}

			updateConfig({ customMaps: [...config.customMaps, entry] });
			mapInput = '';
		} catch (err) {
			lookupError = err instanceof Error ? err.message : 'Failed to fetch map from BeatSaver.';
		} finally {
			loadingMap = false;
		}
	}

	function moveCustomMap(index: number, delta: -1 | 1) {
		const target = index + delta;
		if (target < 0 || target >= config.customMaps.length) return;
		const copy = [...config.customMaps];
		const [item] = copy.splice(index, 1);
		copy.splice(target, 0, item);
		updateConfig({ customMaps: copy });
	}

	function removeCustomMap(index: number) {
		updateConfig({
			customMaps: config.customMaps.filter((_, i) => i !== index)
		});
	}

	function clearCustomMaps() {
		updateConfig({ customMaps: [] });
	}

	async function copyObsUrl() {
		if (typeof window === 'undefined') return;
		const url = `${window.location.origin}/proto/waiting?controls=0`;
		try {
			await navigator.clipboard.writeText(url);
			copiedObsUrl = true;
			clearTimeout(copyTimer);
			copyTimer = setTimeout(() => {
				copiedObsUrl = false;
			}, 2000);
		} catch {
			lookupError = `Copy failed. OBS URL: ${url}`;
		}
	}

	const sources: Array<{ id: LightshowPlaylistSource; label: string }> = [
		{ id: 'custom', label: 'Custom Playlist' },
		{ id: 'pool', label: 'Current Map Pool' },
		{ id: 'both', label: 'Both' }
	];

	const modes: Array<{ id: LightshowPlaybackMode; label: string }> = [
		{ id: 'order', label: 'Order' },
		{ id: 'random', label: 'Random' }
	];
</script>

<div class="proto-drawer-root">
	{#if open}
		<section class="drawer-panel" aria-label="Lightshow Queue Controls">
			<header class="drawer-header">
				<div class="drawer-title-wrap">
					<span class="drawer-kicker display">Prototype</span>
					<h2 class="drawer-title display">Lightshow Queue</h2>
				</div>
				<button
					type="button"
					class="icon-btn"
					onclick={() => {
						open = false;
					}}
					aria-label="Close drawer"
				>
					Close
				</button>
			</header>

			<div class="drawer-body">
				<div class="control-block">
					<span class="block-label">Queue Source</span>
					<div class="segmented-row">
						{#each sources as src (src.id)}
							<button
								type="button"
								class="seg-btn"
								class:active={config.source === src.id}
								onclick={() => updateConfig({ source: src.id })}
							>
								{src.label}
							</button>
						{/each}
					</div>
					<p class="helper-note tabular">
						Active queue: {activeQueue.length} maps ({poolCount} from live pool)
					</p>
				</div>

				<div class="control-block">
					<span class="block-label">Add BeatSaver Map</span>
					<form class="add-form" onsubmit={handleAddMap}>
						<input
							type="text"
							class="text-input"
							placeholder="Key (e.g. 25f) or hash"
							bind:value={mapInput}
							disabled={loadingMap}
						/>
						<button type="submit" class="primary-btn" disabled={loadingMap}>
							{loadingMap ? 'Adding...' : 'Add'}
						</button>
					</form>
					{#if lookupError}
						<p class="error-text" role="alert">{lookupError}</p>
					{/if}
				</div>

				<div class="control-block">
					<div class="block-head">
						<span class="block-label">Custom Playlist ({config.customMaps.length})</span>
						{#if config.customMaps.length > 0}
							<button type="button" class="link-btn" onclick={clearCustomMaps}>Clear</button>
						{/if}
					</div>

					{#if config.customMaps.length === 0}
						<div class="empty-queue">
							No custom maps added yet. Add a BeatSaver key above, or use Current Map Pool.
						</div>
					{:else}
						<ul class="queue-list">
							{#each config.customMaps as entry, i (`${entry.reference}-${i}`)}
								<li class="queue-item">
									<div class="queue-meta">
										<span class="queue-name">{entry.name}</span>
										<div class="queue-tags tabular">
											{#if entry.key}
												<span class="q-tag">!bsr {entry.key}</span>
											{/if}
											<span class="q-tag invert">{formatDifficulty(entry.difficulty)}</span>
											<span class="q-tag">{entry.characteristic}</span>
											<span class="q-time">{formatDuration(entry.durationSeconds)}</span>
										</div>
									</div>
									<div class="queue-actions">
										<button
											type="button"
											class="mini-btn"
											disabled={i === 0}
											onclick={() => moveCustomMap(i, -1)}
											aria-label="Move up"
										>
											↑
										</button>
										<button
											type="button"
											class="mini-btn"
											disabled={i === config.customMaps.length - 1}
											onclick={() => moveCustomMap(i, 1)}
											aria-label="Move down"
										>
											↓
										</button>
										<button
											type="button"
											class="mini-btn danger"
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

				<div class="control-block">
					<span class="block-label">Playback & Audio</span>
					<div class="segmented-row">
						{#each modes as mode (mode.id)}
							<button
								type="button"
								class="seg-btn"
								class:active={config.playbackMode === mode.id}
								onclick={() => updateConfig({ playbackMode: mode.id })}
							>
								{mode.label}
							</button>
						{/each}
					</div>

					<div class="checkbox-row">
						<label class="check-item">
							<input
								type="checkbox"
								checked={config.loop}
								onchange={(e) => updateConfig({ loop: e.currentTarget.checked })}
							/>
							<span>Loop queue</span>
						</label>
						<label class="check-item">
							<input
								type="checkbox"
								checked={config.useMapEnvironment}
								onchange={(e) =>
									updateConfig({ useMapEnvironment: e.currentTarget.checked })}
							/>
							<span>Use Map Environment</span>
						</label>
					</div>

					<label class="slider-row">
						<span class="slider-label tabular">
							Volume ({Math.round(config.masterVolume * 100)}%)
						</span>
						<input
							type="range"
							min="0"
							max="1"
							step="0.02"
							value={config.masterVolume}
							oninput={(e) =>
								updateConfig({ masterVolume: Number(e.currentTarget.value) })}
						/>
					</label>
				</div>
			</div>

			<footer class="drawer-footer">
				<button type="button" class="secondary-btn" onclick={onreload}>
					Reload ChroViewer
				</button>
				<button type="button" class="primary-btn" onclick={copyObsUrl}>
					{copiedObsUrl ? 'Copied OBS URL' : 'Copy OBS URL'}
				</button>
			</footer>
		</section>
	{/if}

	<button
		type="button"
		class="drawer-toggle display"
		onclick={() => {
			open = !open;
		}}
	>
		<span>Lightshow Queue</span>
		<span class="toggle-count tabular">{activeQueue.length}</span>
	</button>
</div>

<style>
	.proto-drawer-root {
		position: fixed;
		right: 18px;
		bottom: 18px;
		z-index: 1000;
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 10px;
		font-family: var(--font-body);
	}

	.drawer-toggle {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		padding: 10px 16px;
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		border: 2px solid var(--line-strong);
		box-shadow: 5px 5px 0 rgba(0, 0, 0, 0.85);
		font-size: 13px;
		font-weight: 900;
		cursor: pointer;
	}

	.toggle-count {
		padding: 2px 7px;
		background: var(--bg-ground);
		color: var(--ink-primary);
		font-size: 12px;
		font-weight: 700;
	}

	.drawer-panel {
		width: 400px;
		max-width: calc(100vw - 32px);
		max-height: calc(100vh - 90px);
		background: var(--bg-plate);
		color: var(--ink-primary);
		border: 2px solid var(--line-strong);
		box-shadow: 10px 10px 0 rgba(0, 0, 0, 0.9);
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}

	.drawer-header {
		padding: 12px 14px;
		background: var(--bg-ground);
		border-bottom: 1.5px solid var(--line-mid);
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}

	.drawer-title-wrap {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.drawer-kicker {
		padding: 2px 6px;
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		font-size: 10px;
		font-weight: 900;
	}

	.drawer-title {
		font-size: 15px;
		font-weight: 700;
	}

	.drawer-body {
		padding: 14px;
		display: flex;
		flex-direction: column;
		gap: 14px;
		overflow-y: auto;
	}

	.control-block {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-bottom: 12px;
		border-bottom: 1px solid var(--line-subtle);
	}

	.control-block:last-child {
		padding-bottom: 0;
		border-bottom: 0;
	}

	.block-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	.block-label {
		font-size: 12px;
		font-weight: 700;
		color: var(--ink-secondary);
	}

	.segmented-row {
		display: flex;
		gap: 6px;
	}

	.seg-btn {
		flex: 1;
		padding: 7px 8px;
		background: var(--bg-elevated);
		color: var(--ink-secondary);
		border: 1.5px solid var(--line-mid);
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
	}

	.seg-btn.active {
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		border-color: var(--line-strong);
		font-weight: 700;
	}

	.helper-note {
		font-size: 12px;
		color: var(--ink-muted);
	}

	.add-form {
		display: flex;
		gap: 6px;
	}

	.text-input {
		flex: 1;
		min-width: 0;
		padding: 7px 10px;
		background: var(--bg-ground);
		color: var(--ink-primary);
		border: 1.5px solid var(--line-bold);
		font-size: 13px;
		font-family: var(--font-body);
	}

	.error-text {
		font-size: 12px;
		color: var(--ink-danger);
	}

	.empty-queue {
		padding: 10px 12px;
		background: var(--bg-ground);
		border: 1px dashed var(--line-mid);
		font-size: 12px;
		color: var(--ink-muted);
		line-height: 1.4;
	}

	.queue-list {
		list-style: none;
		display: flex;
		flex-direction: column;
		gap: 6px;
		max-height: 185px;
		overflow-y: auto;
	}

	.queue-item {
		padding: 8px 10px;
		background: var(--bg-ground);
		border: 1px solid var(--line-mid);
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.queue-meta {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.queue-name {
		font-size: 13px;
		font-weight: 600;
		color: var(--ink-primary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.queue-tags {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 5px;
	}

	.q-tag {
		padding: 1px 5px;
		border: 1px solid var(--line-bold);
		font-size: 10px;
		font-weight: 700;
		color: var(--ink-secondary);
	}

	.q-tag.invert {
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		border-color: var(--line-strong);
	}

	.q-time {
		font-size: 11px;
		color: var(--ink-muted);
	}

	.queue-actions {
		display: flex;
		gap: 4px;
		flex-shrink: 0;
	}

	.mini-btn {
		width: 24px;
		height: 24px;
		background: var(--bg-elevated);
		color: var(--ink-primary);
		border: 1px solid var(--line-mid);
		font-size: 12px;
		font-weight: 700;
		cursor: pointer;
	}

	.mini-btn:disabled {
		opacity: 0.35;
		cursor: default;
	}

	.mini-btn.danger {
		color: var(--ink-danger);
	}

	.checkbox-row {
		display: flex;
		gap: 16px;
		flex-wrap: wrap;
	}

	.check-item {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		font-size: 13px;
		color: var(--ink-primary);
		cursor: pointer;
	}

	.slider-row {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.slider-label {
		font-size: 12px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	.drawer-footer {
		padding: 12px 14px;
		background: var(--bg-ground);
		border-top: 1.5px solid var(--line-mid);
		display: flex;
		gap: 8px;
	}

	.primary-btn,
	.secondary-btn,
	.icon-btn,
	.link-btn {
		font-family: var(--font-body);
		cursor: pointer;
	}

	.primary-btn {
		padding: 7px 12px;
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		border: 1.5px solid var(--line-strong);
		font-size: 12px;
		font-weight: 800;
	}

	.secondary-btn {
		flex: 1;
		padding: 7px 12px;
		background: var(--bg-elevated);
		color: var(--ink-primary);
		border: 1.5px solid var(--line-bold);
		font-size: 12px;
		font-weight: 700;
	}

	.drawer-footer .primary-btn {
		flex: 1;
	}

	.icon-btn {
		padding: 4px 10px;
		background: var(--bg-elevated);
		color: var(--ink-secondary);
		border: 1px solid var(--line-mid);
		font-size: 12px;
		font-weight: 600;
	}

	.link-btn {
		background: none;
		border: 0;
		color: var(--ink-danger);
		font-size: 12px;
		font-weight: 600;
	}

	button:focus-visible,
	input:focus-visible {
		outline: 2px solid var(--line-strong);
		outline-offset: 2px;
	}
</style>
