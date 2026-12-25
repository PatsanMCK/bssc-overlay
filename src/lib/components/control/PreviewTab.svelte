<script lang="ts">
	import type { OverlayState, PreviewFileInfo, SceneId } from '$lib/types';
	import DebouncedInput from './DebouncedInput.svelte';

	let {
		overlay,
		previewFiles,
		loadingPreviews,
		onUpdateState,
		onPatchDebounced,
		onRefreshPreviews,
		onSetScene
	}: {
		overlay: OverlayState;
		previewFiles: PreviewFileInfo[];
		loadingPreviews: boolean;
		onUpdateState: (fn: (d: OverlayState) => void) => void;
		onPatchDebounced: (key: string, fn: (d: OverlayState) => void, delayMs?: number) => void;
		onRefreshPreviews: () => void;
		onSetScene: (scene: SceneId) => void;
	} = $props();
</script>

<div class="panel">
	<div class="panel-head">
		<div>
			<h2 class="display">Local Map Preview (.mp4)</h2>
			<p class="muted">
				Drop <code>.mp4</code> files into <code>static/previews/</code> named by BeatSaver key (e.g. <code>4dc1c.mp4</code>) or hash. If no file matches, the overlay shows a pure black screen.
			</p>
		</div>
		<div class="row-wrap">
			<button class="btn" onclick={onRefreshPreviews} disabled={loadingPreviews}>
				{loadingPreviews ? 'Scanning...' : 'Rescan Folder'}
			</button>
			<button class="btn primary" onclick={() => onSetScene('preview')}>Show Preview Scene</button>
		</div>
	</div>

	<div class="grid-2">
		<label class="field">
			<span>Preview Map (for auto-match &amp; Lower-Third)</span>
			<select
				value={overlay.preview.mapId ?? ''}
				onchange={(e) => {
					const v = (e.target as HTMLSelectElement).value || null;
					onUpdateState((d) => {
						d.preview.mapId = v;
						d.preview.restartToken += 1;
					});
				}}
			>
				{#each overlay.maps as m}
					<option value={m.id}>!bsr {m.key} — {m.songName}</option>
				{/each}
			</select>
		</label>
		<label class="field">
			<span>Local Video Override ({previewFiles.length} found)</span>
			<select
				value={overlay.preview.manualFile ?? ''}
				onchange={(e) => {
					const v = (e.target as HTMLSelectElement).value || null;
					onUpdateState((d) => {
						d.preview.manualFile = v;
						d.preview.forceBlack = false;
						d.preview.restartToken += 1;
					});
				}}
			>
				<option value="">Auto-match by map key / hash</option>
				{#each previewFiles as f}<option value={f.filename}>{f.filename}</option>{/each}
			</select>
		</label>
	</div>

	<div class="row-wrap">
		<button
			class="btn primary"
			onclick={() =>
				onUpdateState((d) => {
					d.preview.playing = !d.preview.playing;
				})}
		>
			{overlay.preview.playing ? 'Pause Video' : 'Play Video'}
		</button>
		<button
			class="btn"
			onclick={() =>
				onUpdateState((d) => {
					d.preview.restartToken += 1;
					d.preview.forceShowcase = false;
					d.preview.playing = true;
				})}
		>
			Restart 0:00
		</button>
		{#each [
			['muted', overlay.preview.muted, 'Muted', 'Audio On'],
			['showHud', overlay.preview.showHud, 'HUD: Visible', 'HUD: Hidden'],
			['forceShowcase', overlay.preview.forceShowcase, 'Split Showcase Active', 'Force Split Showcase'],
			['forceBlack', overlay.preview.forceBlack, 'Black Screen Forced', 'Force Black Screen']
		] as const as [key, on, onLbl, offLbl]}
			<button
				class="btn"
				class:active-toggle={on}
				onclick={() =>
					onUpdateState((d) => {
						d.preview[key] = !d.preview[key];
					})}
			>
				{on ? onLbl : offLbl}
			</button>
		{/each}
	</div>

	<div class="grid-3">
		<label class="field">
			<span>Blur &amp; Split Showcase After (seconds, 0 = off)</span>
			<DebouncedInput
				type="number"
				min={0}
				max={300}
				value={overlay.preview.blurAfterSeconds}
				oninputValue={(v) => {
					const val = Math.max(0, Number(v) || 0);
					onPatchDebounced('pv-blur', (d) => {
						d.preview.blurAfterSeconds = val;
					});
				}}
			/>
		</label>
		<label class="field">
			<span>Volume ({Math.round(overlay.preview.volume * 100)}%)</span>
			<input
				type="range"
				aria-label="Preview volume"
				min="0"
				max="1"
				step="0.05"
				value={overlay.preview.volume}
				oninput={(e) => {
					const v = Number((e.target as HTMLInputElement).value);
					onPatchDebounced(
						'pv-vol',
						(d) => {
							d.preview.volume = v;
						},
						50
					);
				}}
			/>
		</label>
		<label class="field">
			<span>Split Showcase Volume ({Math.round(overlay.preview.showcaseVolume * 100)}%)</span>
			<input
				type="range"
				aria-label="Split showcase volume"
				min="0"
				max="1"
				step="0.05"
				value={overlay.preview.showcaseVolume}
				oninput={(e) => {
					const v = Number((e.target as HTMLInputElement).value);
					onPatchDebounced(
						'pv-showcase-vol',
						(d) => {
							d.preview.showcaseVolume = v;
						},
						50
					);
				}}
			/>
		</label>
	</div>

	{#if previewFiles.length === 0}
		<div class="empty-box">
			No <code>.mp4</code> files currently detected in <code>static/previews/</code>. The Map Preview scene will render a pure black screen until a video file is added.
		</div>
	{/if}
</div>
