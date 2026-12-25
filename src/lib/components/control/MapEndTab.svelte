<script lang="ts">
	import { onDestroy } from 'svelte';
	import { formatAcc } from '$lib/format';
	import type { MapPlayerResult, OverlayState, PlayerSlot, SceneId } from '$lib/types';

	let {
		overlay,
		endMapId = $bindable(),
		endForm = $bindable(),
		endWinnerMode = $bindable(),
		onPushMapResult,
		onRemoveHistoryEntry,
		onClearSeriesLog,
		onSetScene
	}: {
		overlay: OverlayState;
		endMapId: string;
		endForm: Record<PlayerSlot, MapPlayerResult>;
		endWinnerMode: 'auto' | 'p1' | 'p2' | 'draw';
		onPushMapResult: (opts: { addPoint: boolean; switchScene: boolean }) => void;
		onRemoveHistoryEntry: (idx: number) => void;
		onClearSeriesLog: () => void;
		onSetScene: (scene: SceneId) => void;
	} = $props();

	let confirmClearLog = $state(false);
	let confirmClearTimer: ReturnType<typeof setTimeout> | null = null;

	function resetConfirmClear() {
		if (confirmClearTimer) {
			clearTimeout(confirmClearTimer);
			confirmClearTimer = null;
		}
		confirmClearLog = false;
	}

	function handleClearLogClick() {
		if (confirmClearLog) {
			resetConfirmClear();
			onClearSeriesLog();
			return;
		}
		confirmClearLog = true;
		confirmClearTimer = setTimeout(() => {
			confirmClearLog = false;
			confirmClearTimer = null;
		}, 3500);
	}

	onDestroy(resetConfirmClear);
</script>

<div class="panel">
	<div class="panel-head">
		<div>
			<h2 class="display">Map End Result</h2>
			<p class="muted">Enter map accuracies and scores, then push to the Map End scene.</p>
		</div>
		<button
			class="btn"
			class:danger={confirmClearLog}
			onclick={handleClearLogClick}
			onblur={resetConfirmClear}
		>
			{confirmClearLog ? 'Confirm Clear Log?' : 'Clear Series Log'}
		</button>
	</div>

	<div class="grid-2">
		<label class="field">
			<span>Map Played</span>
			<select bind:value={endMapId}>
				{#each overlay.maps as m}<option value={m.id}>!bsr {m.key} — {m.songName}</option>{/each}
			</select>
		</label>
		<label class="field">
			<span>Winner Determination</span>
			<select bind:value={endWinnerMode}>
				<option value="auto">Auto (higher score)</option>
				<option value="p1">Force {overlay.p1.name} (P1)</option>
				<option value="p2">Force {overlay.p2.name} (P2)</option>
				<option value="draw">Draw</option>
			</select>
		</label>
	</div>

	<div class="players-grid">
		{#each ['p1', 'p2'] as const as slot}
			<div class="player-editor {slot}">
				<div class="pe-side {slot}-label">{overlay[slot].name} ({slot.toUpperCase()})</div>
				<div class="grid-2">
					<label class="field">
						<span>Accuracy (%)</span>
						<input
							type="number"
							step="0.01"
							min="0"
							max="100"
							bind:value={endForm[slot].accuracy}
						/>
					</label>
					<label class="field">
						<span>Score</span>
						<input type="number" step="100" min="0" bind:value={endForm[slot].score} />
					</label>
					<label class="field">
						<span>Misses</span>
						<input type="number" min="0" bind:value={endForm[slot].misses} />
					</label>
					<label class="field">
						<span>Bad Cuts</span>
						<input type="number" min="0" bind:value={endForm[slot].badCuts} />
					</label>
				</div>
				<label class="check-field">
					<input type="checkbox" bind:checked={endForm[slot].fullCombo} />
					<span>Full Combo (FC)</span>
				</label>
			</div>
		{/each}
	</div>

	<div class="row-wrap">
		<button class="btn" onclick={() => onPushMapResult({ addPoint: false, switchScene: false })}>
			Update Display Only
		</button>
		<button class="btn" onclick={() => onPushMapResult({ addPoint: false, switchScene: true })}>
			Update &amp; Switch to Map End
		</button>
		<button
			class="btn primary"
			onclick={() => onPushMapResult({ addPoint: true, switchScene: true })}
		>
			Record Result + Add Series Point &amp; Switch
		</button>
		<button class="btn" onclick={() => onSetScene('matchend')}>Show Match End Overview</button>
	</div>

	<div class="sub-box">
		<span class="field-label">
			Match Overview Log ({overlay.mapEnd.history.length} recorded maps)
		</span>
		{#if overlay.mapEnd.history.length === 0}
			<p class="muted">
				Click "Record Result + Add Series Point" after each map to build the Match End overview.
			</p>
		{:else}
			<div class="col-sm">
				{#each overlay.mapEnd.history as entry, idx}
					<div class="history-row tabular">
						<span class="mini-tag">M{idx + 1}</span>
						<strong class="history-map trunc">{entry.mapName}</strong>
						<span class="history-scores">
							{overlay.p1.name} {formatAcc(entry.p1.accuracy)}% vs {overlay.p2.name} {formatAcc(entry.p2.accuracy)}%
						</span>
						<button class="act-btn ban" onclick={() => onRemoveHistoryEntry(idx)}>
							Remove
						</button>
					</div>
				{/each}
			</div>
		{/if}
	</div>
</div>
