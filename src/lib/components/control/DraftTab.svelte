<script lang="ts">
	import { onDestroy } from 'svelte';
	import {
		DRAFT_FLOW_PRESETS,
		canApplyStepToMap,
		computeSyncedFlowStepIndex,
		countRemainingManualProtects,
		formatStepShort,
		getCurrentStep,
		getEffectiveSteps
	} from '$lib/draftFlows';
	import { formatDifficulty } from '$lib/format';
	import { BEAT_SABER_MODIFIERS, DIFFICULTY_OPTIONS } from '$lib/modifiers';
	import type {
		DiscordRollsLive,
		DraftActionType,
		OverlayState,
		PlayerSlot,
		PoolMap
	} from '$lib/types';

	let {
		overlay,
		discordRolls,
		uploadingPool,
		onUpdateState,
		onNotify,
		onHandleBplistUpload,
		onReloadQualifiersPool,
		onMarkMapPlayed,
		onTriggerSideSelectAnimation,
		onUndoLastFlowStep,
		onResetDraftOnly,
		onPostDiscordRollAction,
		onSelectFlowPreset,
		onToggleFlipFlow,
		onAddCustomStep,
		onRemoveCustomStep,
		onMoveCustomStep,
		onApplyCurrentFlowStep,
		onSelectActiveMap,
		onSetMapDifficulty,
		onToggleMapModifier,
		onClearMapModifiers,
		onToggleProtect,
		onSetMapStatus
	}: {
		overlay: OverlayState;
		discordRolls: DiscordRollsLive;
		uploadingPool: boolean;
		onUpdateState: (fn: (d: OverlayState) => void) => void;
		onNotify: (msg: string) => void;
		onHandleBplistUpload: (event: Event) => void;
		onReloadQualifiersPool: () => void;
		onMarkMapPlayed: () => void;
		onTriggerSideSelectAnimation: (winnerSlot?: PlayerSlot) => void;
		onUndoLastFlowStep: () => void;
		onResetDraftOnly: () => void;
		onPostDiscordRollAction: (payload: Record<string, unknown>) => void;
		onSelectFlowPreset: (presetId: string) => void;
		onToggleFlipFlow: () => void;
		onAddCustomStep: (action: DraftActionType, actor: PlayerSlot) => void;
		onRemoveCustomStep: (index: number) => void;
		onMoveCustomStep: (index: number, delta: -1 | 1) => void;
		onApplyCurrentFlowStep: (mapId: string) => void;
		onSelectActiveMap: (mapId: string, songName: string) => void;
		onSetMapDifficulty: (mapId: string, diff: PoolMap['difficulty']) => void;
		onToggleMapModifier: (mapId: string, code: string) => void;
		onClearMapModifiers: (mapId: string) => void;
		onToggleProtect: (mapId: string, slot: PlayerSlot) => void;
		onSetMapStatus: (
			mapId: string,
			kind: 'pick' | 'ban' | 'tb' | 'clear',
			slot?: PlayerSlot | null
		) => void;
	} = $props();

	let showFlowEditor = $state(false);
	let showManualOverride = $state(false);
	let editingMapId = $state<string | null>(null);
	let newStepActor = $state<PlayerSlot>('p1');
	let newStepAction = $state<DraftActionType>('pick');
	let confirmAction = $state<'qualifiers' | 'resetDraft' | null>(null);
	let confirmTimer: ReturnType<typeof setTimeout> | null = null;

	function clearConfirm() {
		if (confirmTimer) {
			clearTimeout(confirmTimer);
			confirmTimer = null;
		}
		confirmAction = null;
	}

	function runConfirmed(action: 'qualifiers' | 'resetDraft', fn: () => void) {
		if (confirmAction === action) {
			clearConfirm();
			fn();
			return;
		}
		clearConfirm();
		confirmAction = action;
		confirmTimer = setTimeout(() => {
			confirmAction = null;
			confirmTimer = null;
		}, 3500);
	}

	onDestroy(clearConfirm);

	const effectiveFlowSteps = $derived(getEffectiveSteps(overlay.draftFlow));
	const activeFlowStep = $derived(getCurrentStep(overlay.draftFlow));
	const remainingManualProtects = $derived(
		countRemainingManualProtects(overlay.draftFlow, overlay.maps)
	);
	const hasLeadingProtects = $derived(overlay.draftFlow.steps[0]?.action === 'protect');
	const isFlowComplete = $derived(
		effectiveFlowSteps.length > 0 &&
			overlay.draftFlow.currentStepIndex >= effectiveFlowSteps.length
	);

	function historyMapNameForStep(stepIdx: number): string | null {
		const entry = overlay.draftFlow.history.find((h) => h.stepIndex === stepIdx);
		return entry ? (overlay.maps.find((m) => m.id === entry.mapId)?.songName ?? null) : null;
	}
</script>

<div class="panel">
	<div class="panel-head">
		<div>
			<h2 class="display">Map Pool &amp; Draft</h2>
			<p class="muted">Select a match flow and click maps in order — turns advance automatically.</p>
		</div>
		<div class="row-wrap">
			<label class="btn file-btn">
				{uploadingPool ? 'Loading .bplist...' : 'Import .bplist'}
				<input type="file" accept=".bplist,.json" onchange={onHandleBplistUpload} hidden />
			</label>
			<button
				class="btn"
				class:danger={confirmAction === 'qualifiers'}
				onclick={() => runConfirmed('qualifiers', onReloadQualifiersPool)}
				onblur={() => {
					if (confirmAction === 'qualifiers') clearConfirm();
				}}
			>
				{confirmAction === 'qualifiers' ? 'Confirm Qualifiers?' : 'Qualifiers Pool'}
			</button>
			<button
				class="btn"
				class:primary={Boolean(overlay.draftFlow.awaitingMapPlay)}
				disabled={!overlay.draftFlow.awaitingMapPlay}
				onclick={onMarkMapPlayed}
				title="Reveal the next draft step on the overlay after the picked map has been played"
			>
				Map Played
			</button>
			<button
				class="btn"
				onclick={() => onTriggerSideSelectAnimation('p1')}
				title="Play the Team 1 side selection roulette animation on the overlay"
			>
				Team 1 Reveal
			</button>
			<button
				class="btn"
				disabled={overlay.draftFlow.history.length === 0}
				onclick={onUndoLastFlowStep}
			>
				Undo Step
			</button>
			<button
				class="btn danger"
				onclick={() => runConfirmed('resetDraft', onResetDraftOnly)}
				onblur={() => {
					if (confirmAction === 'resetDraft') clearConfirm();
				}}
			>
				{confirmAction === 'resetDraft' ? 'Confirm Reset Draft?' : 'Reset Draft'}
			</button>
		</div>
	</div>

	{#if discordRolls.status !== 'disabled' || discordRolls.p1Roll || discordRolls.p2Roll || discordRolls.unmatched.length > 0}
		<div class="dyno-rolls-bar">
			<div class="row-wrap">
				<span class="field-label">Dyno d100</span>
				<span class="dyno-roll-pill tabular">
					{overlay.p1.name}: <strong>{discordRolls.p1Roll?.value ?? '—'}</strong>
				</span>
				<span class="muted">vs</span>
				<span class="dyno-roll-pill tabular">
					{overlay.p2.name}: <strong>{discordRolls.p2Roll?.value ?? '—'}</strong>
				</span>
				{#if discordRolls.p1Roll && discordRolls.p2Roll && discordRolls.p1Roll.value !== discordRolls.p2Roll.value}
					<span class="mini-tag pick">
						Roll winner: {discordRolls.p1Roll.value > discordRolls.p2Roll.value
							? overlay.p1.name
							: overlay.p2.name}
					</span>
				{/if}
				{#if discordRolls.error}<span class="muted">{discordRolls.error}</span>{/if}
			</div>
			<div class="row-wrap">
				<button class="act-btn" onclick={() => onPostDiscordRollAction({ action: 'poll' })}>
					Poll Rolls
				</button>
				<button class="act-btn" onclick={() => onPostDiscordRollAction({ action: 'clear' })}>
					Clear
				</button>
			</div>
		</div>
		{#if discordRolls.unmatched.length > 0}
			<div class="col-sm">
				{#each discordRolls.unmatched as uRoll (uRoll.userId)}
					<div class="dyno-unmatched-item tabular">
						<span>{uRoll.displayName} rolled <strong>{uRoll.value}</strong></span>
						{#each ['p1', 'p2'] as const as slot}
							<button
								class="act-btn"
								onclick={() =>
									onPostDiscordRollAction({
										action: 'assign',
										userId: uRoll.userId,
										slot,
										playerName: overlay[slot].name
									})}
							>
								Assign {overlay[slot].name}
							</button>
						{/each}
					</div>
				{/each}
			</div>
		{/if}
	{/if}

	<div class="sub-box">
		<div class="flow-toolbar">
			<label class="field flow-select-field">
				<span>Match Flow Preset</span>
				<select
					value={overlay.draftFlow.presetId}
					onchange={(e) => {
						const val = (e.target as HTMLSelectElement).value;
						if (val !== 'custom' && val !== 'beatkhana') onSelectFlowPreset(val);
					}}
				>
					{#each DRAFT_FLOW_PRESETS as preset}
						<option value={preset.id}>{preset.name}</option>
					{/each}
					{#if overlay.draftFlow.presetId === 'beatkhana'}
						<option value="beatkhana">
							{overlay.draftFlow.flowName} ({overlay.draftFlow.steps.length} steps)
						</option>
					{/if}
					{#if overlay.draftFlow.presetId === 'custom'}
						<option value="custom">
							Custom Match Flow ({overlay.draftFlow.steps.length} steps)
						</option>
					{/if}
				</select>
			</label>
			<div class="row-wrap">
				{#if remainingManualProtects > 0}
					<button
						class="btn primary"
						onclick={() => {
							onUpdateState((d) => {
								d.draftFlow.manualProtectsDone = true;
								d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
							});
							onNotify('Skipped remaining manual protects & synced to BeatKhana step');
						}}
					>
						Skip Protects ({remainingManualProtects} left)
					</button>
				{/if}
				{#if overlay.draftFlow.presetId === 'beatkhana' && !hasLeadingProtects}
					<button
						class="btn"
						onclick={() => {
							onUpdateState((d) => {
								d.draftFlow.steps = [
									{ actor: 'p1', action: 'protect' },
									{ actor: 'p2', action: 'protect' },
									...d.draftFlow.steps
								];
								d.draftFlow.manualProtectsDone = false;
								d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
							});
							onNotify('Added manual P1/P2 Protect steps before BeatKhana flow');
						}}
					>
						+ Add P1/P2 Protects
					</button>
				{/if}
				<button
					class="btn"
					class:active-toggle={overlay.draftFlow.flipped}
					onclick={onToggleFlipFlow}
				>
					{overlay.draftFlow.flipped ? 'Flipped: P2 Starts' : 'Standard: P1 Starts'}
				</button>
				<button
					class="btn"
					class:active-toggle={overlay.draftFlow.autoTiebreaker}
					onclick={() =>
						onUpdateState((d) => {
							d.draftFlow.autoTiebreaker = !d.draftFlow.autoTiebreaker;
						})}
				>
					Auto-TB: {overlay.draftFlow.autoTiebreaker ? 'On' : 'Off'}
				</button>
				<button
					class="btn"
					class:active-toggle={showFlowEditor}
					onclick={() => (showFlowEditor = !showFlowEditor)}
				>
					{showFlowEditor ? 'Done Editing Flow' : 'Customize Steps'}
				</button>
				<button
					class="btn"
					class:active-toggle={showManualOverride}
					onclick={() => (showManualOverride = !showManualOverride)}
				>
					{showManualOverride ? 'Hide Manual Override' : 'Manual Override'}
				</button>
			</div>
		</div>

		<div class="flow-timeline">
			{#each effectiveFlowSteps as step, idx}
				{@const isDone = idx < overlay.draftFlow.currentStepIndex}
				{@const isActive = idx === overlay.draftFlow.currentStepIndex}
				{@const chosenMap = historyMapNameForStep(idx)}
				<div
					class="step-chip {step.action} {step.actor ?? 'tb'}"
					class:done={isDone}
					class:active={isActive}
				>
					<div class="step-chip-top">
						<span class="step-idx tabular">{idx + 1}</span>
						<span class="trunc">
							{formatStepShort(step, overlay.p1.name, overlay.p2.name)}
						</span>
					</div>
					{#if chosenMap}
						<div class="step-chosen trunc">{chosenMap}</div>
					{:else if isActive}
						<div class="step-now">
							{overlay.draftFlow.awaitingMapPlay ? 'Hidden (awaiting Map Played)' : 'Active step'}
						</div>
					{/if}
				</div>
			{/each}
		</div>

		{#if showFlowEditor}
			<div class="sub-box">
				<div class="row-between">
					<span class="field-label">
						Edit Match Flow Steps ({overlay.draftFlow.steps.length})
					</span>
					<div class="row-wrap">
						<select bind:value={newStepActor} disabled={newStepAction === 'tiebreaker'}>
							<option value="p1">P1 ({overlay.p1.name})</option>
							<option value="p2">P2 ({overlay.p2.name})</option>
						</select>
						<select bind:value={newStepAction}>
							<option value="protect">Protect</option>
							<option value="ban">Ban</option>
							<option value="pick">Pick</option>
							<option value="tiebreaker">Tiebreaker</option>
						</select>
						<button class="btn primary" onclick={() => onAddCustomStep(newStepAction, newStepActor)}>
							+ Add Step
						</button>
					</div>
				</div>
				<div class="editor-list">
					{#each overlay.draftFlow.steps as step, idx}
						<div class="editor-row">
							<span class="step-idx tabular">{idx + 1}</span>
							<span class="editor-step-label">{formatStepShort(step, 'P1', 'P2')}</span>
							<div class="btn-group">
								<button
									class="act-btn"
									disabled={idx === 0}
									onclick={() => onMoveCustomStep(idx, -1)}
									aria-label={`Move step ${idx + 1} up`}
								>
									↑
								</button>
								<button
									class="act-btn"
									disabled={idx === overlay.draftFlow.steps.length - 1}
									onclick={() => onMoveCustomStep(idx, 1)}
									aria-label={`Move step ${idx + 1} down`}
								>
									↓
								</button>
								<button
									class="act-btn ban"
									onclick={() => onRemoveCustomStep(idx)}
									aria-label={`Remove step ${idx + 1}`}
								>
									✕
								</button>
							</div>
						</div>
					{/each}
				</div>
			</div>
		{/if}
	</div>

	<div class="col-md">
		{#each overlay.maps as map (map.id)}
			{@const eligibility = canApplyStepToMap(activeFlowStep, map)}
			<div
				class="map-row"
				class:is-picked={map.status === 'picked'}
				class:is-banned={map.status === 'banned'}
				class:is-protected={map.protectedBy !== null}
				class:is-tb={map.status === 'tiebreaker'}
			>
				{#if map.coverUrl}
					<img src={map.coverUrl} alt={map.songName} class="row-cover" />
				{:else}
					<div class="row-cover"></div>
				{/if}
				<div class="row-info">
					<div class="row-title">
						<strong>{map.songName}</strong>
						<span class="mini-tag tabular">!bsr {map.key}</span>
						<span class="mini-tag">{formatDifficulty(map.difficulty)}</span>
						{#if map.modifiers?.length}
							<span class="mini-tag mod tabular">{map.modifiers.join(' + ')}</span>
						{/if}
						{#if map.protectedBy}
							<span class="mini-tag gold">Protected ({overlay[map.protectedBy].name})</span>
						{/if}
						{#if map.status === 'picked'}
							<span class="mini-tag pick">
								Pick #{map.pickOrder} ({map.actionedBy ? overlay[map.actionedBy].name : ''})
							</span>
						{:else if map.status === 'banned'}
							<span class="mini-tag ban">
								Banned ({map.actionedBy ? overlay[map.actionedBy].name : ''})
							</span>
						{:else if map.status === 'tiebreaker'}
							<span class="mini-tag tb">TB</span>
						{/if}
					</div>
					<div class="row-sub">
						{map.songAuthorName} — Mapped by {map.levelAuthorName} ({Math.round(map.bpm)} BPM / {map.nps} NPS)
					</div>
				</div>

				<div class="row-flow-action">
					{#if activeFlowStep}
						<button
							class="guided-btn {activeFlowStep.action} {activeFlowStep.actor ?? 'tb'}"
							disabled={!eligibility.ok}
							onclick={() => onApplyCurrentFlowStep(map.id)}
						>
							{eligibility.ok
								? formatStepShort(activeFlowStep, overlay.p1.name, overlay.p2.name)
								: eligibility.reason}
						</button>
					{:else if isFlowComplete}
						<span class="flow-done-tag">Draft Done</span>
					{/if}
					<button
						class="act-btn"
						class:selected={editingMapId === map.id}
						onclick={() => (editingMapId = editingMapId === map.id ? null : map.id)}
					>
						Diff / Mods
					</button>
					<button
						class="act-btn"
						onclick={() => onSelectActiveMap(map.id, map.songName)}
					>
						Set Active
					</button>
				</div>

				{#if editingMapId === map.id}
					<div class="map-meta-editor">
						<label class="inline-field">
							<span>Difficulty</span>
							<select
								value={map.difficulty}
								onchange={(e) =>
									onSetMapDifficulty(
										map.id,
										(e.target as HTMLSelectElement).value as PoolMap['difficulty']
									)}
							>
								{#each DIFFICULTY_OPTIONS as opt}
									<option value={opt.value}>{opt.label}</option>
								{/each}
							</select>
						</label>
						<div class="row-wrap">
							<span class="mods-label">Modifiers</span>
							<div class="mods-chips">
								{#each BEAT_SABER_MODIFIERS as mod}
									<button
										class="act-btn mod-chip tabular"
										class:selected={map.modifiers?.includes(mod.code) ?? false}
										title={mod.label}
										onclick={() => onToggleMapModifier(map.id, mod.code)}
									>
										{mod.code}
									</button>
								{/each}
								{#if map.modifiers?.length}
									<button class="act-btn ban" onclick={() => onClearMapModifiers(map.id)}>
										Clear Mods
									</button>
								{/if}
							</div>
						</div>
					</div>
				{/if}

				{#if showManualOverride}
					<div class="row-controls">
						<div class="btn-group">
							{#each ['p1', 'p2'] as const as s}
								<button
									class="act-btn gold"
									class:selected={map.protectedBy === s}
									onclick={() => onToggleProtect(map.id, s)}
								>
									Prot {s.toUpperCase()}
								</button>
							{/each}
						</div>
						<div class="btn-group">
							{#each ['p1', 'p2'] as const as s}
								<button
									class="act-btn pick"
									class:selected={map.status === 'picked' && map.actionedBy === s}
									onclick={() => onSetMapStatus(map.id, 'pick', s)}
								>
									Pick {s.toUpperCase()}
								</button>
							{/each}
						</div>
						<div class="btn-group">
							{#each ['p1', 'p2'] as const as s}
								<button
									class="act-btn ban"
									class:selected={map.status === 'banned' && map.actionedBy === s}
									onclick={() => onSetMapStatus(map.id, 'ban', s)}
								>
									Ban {s.toUpperCase()}
								</button>
							{/each}
						</div>
						<div class="btn-group">
							<button
								class="act-btn"
								class:selected={map.status === 'tiebreaker'}
								onclick={() => onSetMapStatus(map.id, 'tb')}
							>
								TB
							</button>
							<button class="act-btn" onclick={() => onSetMapStatus(map.id, 'clear')}>
								Clear
							</button>
						</div>
					</div>
				{/if}
			</div>
		{/each}
	</div>
</div>
