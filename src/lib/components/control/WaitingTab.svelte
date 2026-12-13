<script lang="ts">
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
</script>

<div class="panel">
	<div class="panel-head">
		<div>
			<h2 class="display">Waiting for Match</h2>
			<p class="muted">Control countdown timer, center headline, and countdown label.</p>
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
</div>
