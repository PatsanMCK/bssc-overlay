<script lang="ts">
	import { createEventTrigger } from '$lib/client/eventTrigger.svelte';
	import { prefersReducedMotion } from '$lib/format';
	import { buildSideSelectRollSchedule } from '$lib/overlayLogic';
	import type { PlayerSlot, SideSelectEvent } from '$lib/types';
	import OverlayEventModal from './OverlayEventModal.svelte';
	import SabaMark from './SabaMark.svelte';

	let { event, synced = true }: { event: SideSelectEvent | null; synced?: boolean } = $props();

	const LOCK_HOLD_MS = 2600;
	const EXIT_DURATION_MS = 220;

	let activeEvent = $state<SideSelectEvent | null>(null);
	let phase = $state<'rolling' | 'locked' | 'exiting'>('rolling');
	let highlightSlot = $state<PlayerSlot>('p1');
	let displayP1Roll = $state<number | null>(null);
	let displayP2Roll = $state<number | null>(null);

	createEventTrigger({
		getEvent: () => event,
		getSynced: () => synced,
		onTrigger: (ev, schedule) => {
			const snapshot: SideSelectEvent = { ...ev };
			const reducedMotion = prefersReducedMotion();
			activeEvent = snapshot;

			if (reducedMotion) {
				highlightSlot = snapshot.winnerSlot;
				displayP1Roll = snapshot.p1Roll ?? null;
				displayP2Roll = snapshot.p2Roll ?? null;
				phase = 'locked';
				schedule(() => {
					phase = 'exiting';
				}, LOCK_HOLD_MS + 400);
				schedule(() => {
					activeEvent = null;
				}, LOCK_HOLD_MS + 400 + EXIT_DURATION_MS);
				return;
			}

			phase = 'rolling';
			const hasRolls = snapshot.p1Roll != null || snapshot.p2Roll != null;
			const rollSchedule = buildSideSelectRollSchedule(snapshot.winnerSlot, hasRolls);
			let elapsed = 0;

			for (const step of rollSchedule) {
				const stepAtMs = elapsed;
				schedule(() => {
					highlightSlot = step.slot;
					displayP1Roll = step.fakeP1;
					displayP2Roll = step.fakeP2;
				}, stepAtMs);
				elapsed += step.delayMs;
			}

			schedule(() => {
				highlightSlot = snapshot.winnerSlot;
				displayP1Roll = snapshot.p1Roll ?? null;
				displayP2Roll = snapshot.p2Roll ?? null;
				phase = 'locked';
			}, elapsed);

			schedule(() => {
				phase = 'exiting';
			}, elapsed + LOCK_HOLD_MS);

			schedule(() => {
				activeEvent = null;
			}, elapsed + LOCK_HOLD_MS + EXIT_DURATION_MS);
		}
	});
</script>

{#if activeEvent}
	{@const winner = activeEvent.winnerSlot}
	{@const hasRolls = activeEvent.p1Roll != null || activeEvent.p2Roll != null}
	{@const rollWin = activeEvent.rollWinnerSlot ?? null}
	{@const winRollVal =
		rollWin === 'p1' ? activeEvent.p1Roll : rollWin === 'p2' ? activeEvent.p2Roll : null}
	{@const loseRollVal =
		rollWin === 'p1' ? activeEvent.p2Roll : rollWin === 'p2' ? activeEvent.p1Roll : null}
	<OverlayEventModal zIndex={65} width={980} exiting={phase === 'exiting'} extraClass="ss-backdrop">
		<div
			class="ss-card"
			class:win-p1={phase === 'locked' && winner === 'p1'}
			class:win-p2={phase === 'locked' && winner === 'p2'}
		>
			<header class="ss-top">
				<div class="ss-brand">
					<div class="ss-logo">
						<SabaMark />
					</div>
					<div class="ss-heading">
						<span class="ss-title display">Team 1 Side Selection</span>
						{#if activeEvent.roundName}
							<span class="ss-sub">{activeEvent.roundName}</span>
						{/if}
					</div>
				</div>
				<div class="ss-status display">
					{phase === 'locked' ? 'Team 1 Locked' : 'Deciding'}
				</div>
			</header>

			{#snippet playerSlot(slot: PlayerSlot, name: string, avatar: string | undefined, displayRoll: number | null)}
				<div
					class="ss-slot {slot}"
					class:active={highlightSlot === slot}
					class:winner={phase === 'locked' && winner === slot}
					class:loser={phase === 'locked' && winner !== slot}
				>
					<div class="ss-slot-edge"></div>
					<div class="ss-slot-body">
						<div class="ss-avatar-wrap">
							<img src={avatar || '/saba-mark-white.png'} alt="" class="ss-avatar" />
						</div>
						<div class="ss-name display">{name}</div>
						{#if hasRolls}
							<div
								class="ss-roll-chip tabular"
								class:roll-win={phase === 'locked' && rollWin === slot}
							>
								<span class="ss-roll-lbl">d100 Roll</span>
								<strong class="ss-roll-val display">{displayRoll ?? '—'}</strong>
							</div>
						{/if}
						<div class="ss-role display" class:roll-choice={phase === 'locked' && rollWin === slot && winner !== slot}>
							{#if phase === 'locked'}
								{#if winner === slot}
									{rollWin === slot ? 'Won Roll / Chose Team 1' : 'Team 1'}
								{:else}
									{rollWin === slot ? 'Won Roll / Chose Team 2' : 'Team 2'}
								{/if}
							{:else}
								{highlightSlot === slot ? 'Team 1' : 'Team 2'}
							{/if}
						</div>
					</div>
				</div>
			{/snippet}

			<div class="ss-arena">
				{@render playerSlot('p1', activeEvent.p1Name, activeEvent.p1Avatar, displayP1Roll)}

				<!-- Center Divider -->
				<div class="ss-vs-col">
					<span class="ss-vs display">VS</span>
				</div>

				{@render playerSlot('p2', activeEvent.p2Name, activeEvent.p2Avatar, displayP2Roll)}
			</div>

			{#if phase === 'locked' && rollWin && winRollVal != null && loseRollVal != null}
				<div class="ss-callout tabular">
					<strong>{activeEvent.rollWinnerName}</strong> won Dyno roll ({winRollVal} vs {loseRollVal}) and chose
					<strong>{activeEvent.rollWinnerChose === 'team2' ? 'Team 2' : 'Team 1'}</strong>
				</div>
			{/if}

			<div class="ss-timer">
				{#if phase === 'locked'}
					<div class="ss-timer-fill" style:--hold={`${LOCK_HOLD_MS}ms`}></div>
				{/if}
			</div>
		</div>
	</OverlayEventModal>
{/if}

<style>
	:global(.ss-backdrop .ov-modal-card) {
		animation: ssPop 300ms var(--ease-snap) both;
	}

	.ss-top {
		height: 76px;
		padding: 0 28px;
		border-bottom: 2px solid var(--line-strong);
		background: var(--bg-ground);
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 20px;
	}

	.ss-brand {
		display: flex;
		align-items: center;
		gap: 16px;
		min-width: 0;
	}

	.ss-logo {
		width: 44px;
		height: 44px;
		background: var(--bg-invert);
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}

	.ss-logo :global(img) {
		width: 32px;
		height: auto;
		display: block;
	}

	.ss-heading {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}

	.ss-title {
		font-size: 20px;
		font-weight: 900;
		letter-spacing: 0.06em;
		color: var(--ink-primary);
	}

	.ss-sub {
		font-size: 13px;
		color: var(--ink-secondary);
	}

	.ss-status {
		font-size: 14px;
		font-weight: 900;
		letter-spacing: 0.1em;
		padding: 8px 16px;
		border: 2px solid var(--line-strong);
		background: var(--bg-plate);
		color: var(--ink-primary);
		flex-shrink: 0;
	}

	.ss-card.win-p1 .ss-status {
		background: var(--accent-p1);
		border-color: var(--accent-p1);
		color: #ffffff;
	}

	.ss-card.win-p2 .ss-status {
		background: var(--accent-p2);
		border-color: var(--accent-p2);
		color: #ffffff;
	}

	.ss-arena {
		display: grid;
		grid-template-columns: 1fr 92px 1fr;
		align-items: stretch;
		background: var(--bg-plate);
	}

	.ss-slot {
		display: flex;
		flex-direction: column;
		background: var(--bg-plate);
		opacity: 0.45;
		transition:
			opacity 90ms linear,
			background 90ms linear,
			transform 160ms var(--ease-snap);
	}

	.ss-slot.active {
		opacity: 1;
		background: var(--bg-elevated);
	}

	.ss-slot.winner {
		opacity: 1;
		background: var(--bg-elevated);
		animation: ssWinnerPulse 320ms var(--ease-snap) both;
	}

	.ss-slot.loser {
		opacity: 0.72;
	}

	.ss-slot-edge {
		height: 6px;
		width: 100%;
		background: var(--line-subtle);
		transition: background 90ms linear;
	}

	.ss-slot.p1.active .ss-slot-edge,
	.ss-slot.p1.winner .ss-slot-edge {
		background: var(--accent-p1);
	}

	.ss-slot.p2.active .ss-slot-edge,
	.ss-slot.p2.winner .ss-slot-edge {
		background: var(--accent-p2);
	}

	.ss-slot-body {
		padding: 32px 24px 28px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 14px;
		text-align: center;
	}

	.ss-avatar-wrap {
		width: 120px;
		height: 120px;
		border: 2px solid var(--line-mid);
		background: var(--bg-plate);
		overflow: hidden;
		transition: border-color 90ms linear;
	}

	.ss-slot.active .ss-avatar-wrap,
	.ss-slot.winner .ss-avatar-wrap {
		border-color: var(--line-strong);
		border-width: 3px;
	}

	.ss-avatar {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.ss-name {
		font-size: 26px;
		font-weight: 900;
		color: var(--ink-primary);
		max-width: 100%;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		letter-spacing: -0.02em;
	}

	.ss-roll-chip {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		padding: 6px 14px;
		border: 1.5px solid var(--line-mid);
		background: var(--bg-ground);
	}

	.ss-roll-chip.roll-win {
		border-color: var(--line-strong);
		background: var(--bg-invert);
		color: var(--ink-on-invert);
	}

	.ss-roll-lbl {
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.08em;
		color: var(--ink-muted);
	}

	.ss-roll-chip.roll-win .ss-roll-lbl {
		color: var(--ink-on-invert);
	}

	.ss-roll-val {
		font-size: 20px;
		font-weight: 900;
		line-height: 1;
	}

	.ss-role {
		font-size: 12px;
		font-weight: 900;
		letter-spacing: 0.08em;
		padding: 7px 14px;
		border: 1.5px solid var(--line-mid);
		color: var(--ink-muted);
		background: var(--bg-ground);
	}

	.ss-slot.active .ss-role {
		border-color: var(--line-strong);
		color: var(--ink-primary);
	}

	.ss-slot.p1.winner .ss-role {
		background: var(--accent-p1);
		border-color: var(--accent-p1);
		color: #ffffff;
	}

	.ss-slot.p2.winner .ss-role {
		background: var(--accent-p2);
		border-color: var(--accent-p2);
		color: #ffffff;
	}

	.ss-role.roll-choice {
		border-color: var(--line-strong);
		color: var(--ink-primary);
	}

	.ss-vs-col {
		display: flex;
		align-items: center;
		justify-content: center;
		border-left: 1px solid var(--line-subtle);
		border-right: 1px solid var(--line-subtle);
		background: var(--bg-ground);
	}

	.ss-vs {
		font-size: 22px;
		font-weight: 900;
		letter-spacing: 0.08em;
		color: var(--ink-muted);
	}

	.ss-callout {
		padding: 12px 24px;
		border-top: 1px solid var(--line-subtle);
		background: var(--bg-plate);
		text-align: center;
		font-size: 15px;
		color: var(--ink-secondary);
	}

	.ss-callout strong {
		color: var(--ink-primary);
	}

	.ss-timer {
		height: 4px;
		width: 100%;
		background: rgba(255, 255, 255, 0.14);
	}

	.ss-timer-fill {
		height: 100%;
		width: 100%;
		background: #ffffff;
		transform-origin: left center;
		animation: ovTimerDrain var(--hold, 2600ms) linear forwards;
	}

	.ss-card.win-p1 .ss-timer-fill { background: var(--accent-p1); }
	.ss-card.win-p2 .ss-timer-fill { background: var(--accent-p2); }

	@keyframes ssPop { from { opacity: 0; transform: scale(0.95) translateY(14px); } to { opacity: 1; transform: scale(1) translateY(0); } }
	@keyframes ssWinnerPulse { 0% { transform: scale(0.985); } 55% { transform: scale(1.02); } 100% { transform: scale(1); } }
</style>
