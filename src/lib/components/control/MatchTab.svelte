<script lang="ts">
	import { formatDuration } from '$lib/format';
	import { sanitizeMediaUrl } from '$lib/mediaUrl';
	import { DEFAULT_FALLBACK_AVATAR } from '$lib/services/beatkhanaProcessor';
	import type { OverlayState, PlayerSlot } from '$lib/types';
	import DebouncedInput from './DebouncedInput.svelte';

	let {
		overlay,
		playerQueries = $bindable(),
		fetchingPlayers,
		breakDurationSec = $bindable(),
		breakBusy,
		breakStatusHint,
		breakIsActive,
		breakIsIndefinite,
		breakRemainingSec,
		bkLiveMatchConnected,
		bkTimeoutAvailability,
		onUpdateState,
		onPatchDebounced,
		onSwapPlayers,
		onAdjustScore,
		onToggleReplayAvailable,
		onTriggerReplayCall,
		onLookupPlayer,
		onHandlePfpUpload,
		onResetReplays,
		onStartBreakTimeout,
		onExtendBreakTimeout,
		onEndBreakTimeout
	}: {
		overlay: OverlayState;
		playerQueries: Record<PlayerSlot, string>;
		fetchingPlayers: Record<PlayerSlot, boolean>;
		breakDurationSec: number;
		breakBusy: boolean;
		breakStatusHint: string;
		breakIsActive: boolean;
		breakIsIndefinite: boolean;
		breakRemainingSec: number;
		bkLiveMatchConnected: boolean;
		bkTimeoutAvailability: { allowed: boolean; reason?: string | null } | null;
		onUpdateState: (fn: (d: OverlayState) => void) => void;
		onPatchDebounced: (key: string, fn: (d: OverlayState) => void, delayMs?: number) => void;
		onSwapPlayers: () => void;
		onAdjustScore: (slot: PlayerSlot, delta: number) => void;
		onToggleReplayAvailable: (slot: PlayerSlot) => void;
		onTriggerReplayCall: (slot: PlayerSlot, consumeQuota?: boolean) => void;
		onLookupPlayer: (slot: PlayerSlot) => void;
		onHandlePfpUpload: (slot: PlayerSlot, event: Event) => void;
		onResetReplays: () => void;
		onStartBreakTimeout: (
			kind: 'team' | 'technical',
			slot?: PlayerSlot | null,
			durationSeconds?: number
		) => void;
		onExtendBreakTimeout: (extraSec?: number) => void;
		onEndBreakTimeout: () => void;
	} = $props();
</script>

<div class="panel">
	<div class="panel-head">
		<div>
			<h2 class="display">Match &amp; Players</h2>
			<p class="muted">
				Update series score, round info, manual PFPs, or pull players from ScoreSaber (BeatLeader fallback).
			</p>
		</div>
		<button class="btn" onclick={onSwapPlayers}>Swap P1 ↔ P2</button>
	</div>

	<div class="grid-3">
		<label class="field">
			<span>Round Name</span>
			<DebouncedInput
				value={overlay.roundName}
				oninputValue={(v) =>
					onPatchDebounced('roundName', (d) => {
						d.roundName = v;
					})}
			/>
		</label>
		<label class="field">
			<span>Best Of</span>
			<select
				value={overlay.bestOf}
				onchange={(e) => {
					const v = Number((e.target as HTMLSelectElement).value);
					onUpdateState((d) => {
						d.bestOf = v;
					});
				}}
			>
				<option value={3}>Bo3 (First to 2)</option>
				<option value={5}>Bo5 (First to 3)</option>
				<option value={7}>Bo7 (First to 4)</option>
			</select>
		</label>
		<label class="field">
			<span>Pool Label</span>
			<DebouncedInput
				value={overlay.poolName}
				oninputValue={(v) =>
					onPatchDebounced('poolName', (d) => {
						d.poolName = v;
					})}
			/>
		</label>
	</div>

	<div class="players-grid">
		{#each ['p1', 'p2'] as const as slot}
			{@const player = overlay[slot]}
			<div class="player-editor {slot}">
				<div class="pe-head">
					<img src={player.avatarUrl} alt="" class="pe-avatar" />
					<div class="pe-title">
						<div class="row-wrap">
							<span class="pe-side {slot}-label">
								{slot === 'p1' ? 'Player 1 (Left)' : 'Player 2 (Right)'}
							</span>
							<span class="mini-tag">
								{player.source === 'beatleader' ? 'BeatLeader' : 'ScoreSaber'}
							</span>
						</div>
						<strong class="display">{player.name}</strong>
					</div>
					<div class="row-wrap">
						<button class="btn" onclick={() => onAdjustScore(slot, -1)}>−</button>
						<span class="step-val display tabular">{player.score}</span>
						<button class="btn primary" onclick={() => onAdjustScore(slot, 1)}>+</button>
					</div>
				</div>

				<div class="pe-replay-bar">
					<div class="row-wrap">
						<span class="pe-replay-lbl">Replay</span>
						<button
							class="btn small"
							class:primary={(player.replaysRemaining ?? 1) > 0}
							onclick={() => onToggleReplayAvailable(slot)}
						>
							{(player.replaysRemaining ?? 1) > 0 ? 'Available' : 'Used'}
						</button>
					</div>
					<div class="row-wrap">
						<button
							class="btn primary small"
							onclick={() => onTriggerReplayCall(slot, true)}
						>
							Call Replay
						</button>
						<button
							class="btn small"
							onclick={() => onTriggerReplayCall(slot, false)}
						>
							Preview Anim
						</button>
					</div>
				</div>

				<div class="lookup-row">
					<input
						type="text"
						placeholder="ScoreSaber / BeatLeader URL, ID, or name..."
						bind:value={playerQueries[slot]}
						onkeydown={(e) => e.key === 'Enter' && onLookupPlayer(slot)}
					/>
					<button
						class="btn"
						disabled={fetchingPlayers[slot]}
						onclick={() => onLookupPlayer(slot)}
					>
						{fetchingPlayers[slot] ? 'Fetching...' : 'Fetch Player'}
					</button>
				</div>

				<div class="grid-2">
					<label class="field">
						<span>Display Name</span>
						<DebouncedInput
							value={player.name}
							oninputValue={(v) =>
								onPatchDebounced(`name-${slot}`, (d) => {
									d[slot].name = v;
								})}
						/>
					</label>
					<label class="field">
						<span>Seed #</span>
						<DebouncedInput
							type="number"
							min={0}
							value={player.seed}
							oninputValue={(v) => {
								const parsed = parseInt(v, 10);
								if (Number.isFinite(parsed) && parsed >= 0) {
									onPatchDebounced(`seed-${slot}`, (d) => {
										d[slot].seed = parsed;
									});
								}
							}}
						/>
					</label>
				</div>

				<div class="field">
					<span>Profile Picture (URL or local upload)</span>
					<div class="lookup-row">
						<DebouncedInput
							placeholder="https://... or upload an image"
							value={typeof player.avatarUrl === 'string' &&
							(player.avatarUrl.startsWith('data:') || player.avatarUrl === DEFAULT_FALLBACK_AVATAR)
								? ''
								: (player.avatarUrl ?? '')}
							oninputValue={(v) => {
								const sanitized = sanitizeMediaUrl(v, '', { allowRasterDataUri: true });
								onPatchDebounced(`pfp-${slot}`, (d) => {
									d[slot].avatarUrl = sanitized || DEFAULT_FALLBACK_AVATAR;
								});
							}}
						/>
						<label class="btn file-btn">
							Upload PFP
							<input
								type="file"
								accept="image/*"
								onchange={(e) => onHandlePfpUpload(slot, e)}
								hidden
							/>
						</label>
					</div>
				</div>
			</div>
		{/each}
	</div>

	<div class="broadcast-ops-card">
		<div class="row-between">
			<div>
				<h3 class="display ops-title">Break / Timeout</h3>
				<p class="muted">
					Trigger a 5-minute break curtain on the overlay (syncs with BeatKhana! <code>match:callTimeout</code> / <code>match:endTimeout</code> when connected).
				</p>
			</div>
			<div class="row-wrap">
				<button class="btn small" onclick={onResetReplays}>Reset Both Replays</button>
				<span class="ops-sync-tag" class:online={bkLiveMatchConnected}>
					{bkLiveMatchConnected ? 'BeatKhana! Timeout Sync Live' : 'Local Overlay Mode'}
				</span>
			</div>
		</div>

		<div class="ops-block">
			<div class="row-between">
				<span class="field-label">Break Duration</span>
				<div class="row-wrap">
					{#each [180, 300, 600] as sec}
						<button
							class="btn small"
							class:primary={breakDurationSec === sec}
							onclick={() => (breakDurationSec = sec)}
						>
							{sec / 60}m
						</button>
					{/each}
				</div>
			</div>
			<div class="row-wrap">
				<button
					class="btn p1-tint"
					disabled={breakBusy}
					onclick={() => onStartBreakTimeout('team', 'p1')}
				>
					{overlay.p1.name} Break ({formatDuration(breakDurationSec)})
				</button>
				<button
					class="btn p2-tint"
					disabled={breakBusy}
					onclick={() => onStartBreakTimeout('team', 'p2')}
				>
					{overlay.p2.name} Break ({formatDuration(breakDurationSec)})
				</button>
				<button
					class="btn primary"
					disabled={breakBusy}
					onclick={() => onStartBreakTimeout('technical', null)}
				>
					Technical Break (No Timer)
				</button>
			</div>
			{#if breakIsActive}
				<div class="ops-active-break tabular">
					<div class="row-wrap">
						<span class="ops-active-clock display">
							{breakIsIndefinite ? 'STAND BY' : formatDuration(breakRemainingSec)}
						</span>
						<span>
							{#if breakIsIndefinite}
								Active: <strong>Technical Break</strong> (Local, no timer)
							{:else}
								Active: <strong>{overlay.breakTimeout.callerName}</strong> ({overlay.breakTimeout.source === 'beatkhana' ? 'BeatKhana!' : 'Manual'})
							{/if}
						</span>
					</div>
					<div class="row-wrap">
						{#if !breakIsIndefinite}
							<button
								class="btn small"
								disabled={overlay.breakTimeout.source === 'beatkhana'}
								title={overlay.breakTimeout.source === 'beatkhana'
									? 'BeatKhana! manages this break timer'
									: undefined}
								onclick={() => onExtendBreakTimeout(60)}
							>
								+1:00
							</button>
						{/if}
						<button
							class="btn danger small"
							disabled={breakBusy}
							onclick={onEndBreakTimeout}
						>
							End Break
						</button>
					</div>
				</div>
			{/if}
			{#if breakStatusHint}
				<div class="ops-hint muted">{breakStatusHint}</div>
			{:else if bkTimeoutAvailability && !bkTimeoutAvailability.allowed && bkTimeoutAvailability.reason}
				<div class="ops-hint muted">
					BeatKhana! status: {bkTimeoutAvailability.reason} (override enabled for host/ref)
				</div>
			{/if}
		</div>
	</div>
</div>
