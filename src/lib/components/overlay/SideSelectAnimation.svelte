<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import type { PlayerSlot, SideSelectEvent } from '$lib/types';

	let { event }: { event: SideSelectEvent | null } = $props();

	const ROLL_DELAYS_MS = [70, 75, 85, 95, 110, 130, 155, 185, 225, 275, 330];
	const LOCK_HOLD_MS = 2600;
	const EXIT_DURATION_MS = 220;

	let activeEvent = $state<SideSelectEvent | null>(null);
	let phase = $state<'rolling' | 'locked' | 'exiting'>('rolling');
	let highlightSlot = $state<PlayerSlot>('p1');
	let displayP1Roll = $state<number | null>(null);
	let displayP2Roll = $state<number | null>(null);
	let lastSeenSeq = untrack(() => event?.seq ?? 0);
	let timers: ReturnType<typeof setTimeout>[] = [];

	function clearAllTimers() {
		for (const t of timers) clearTimeout(t);
		timers = [];
	}

	onMount(() => {
		return () => clearAllTimers();
	});

	$effect(() => {
		if (!event || event.seq === lastSeenSeq) return;
		lastSeenSeq = event.seq;
		clearAllTimers();

		const snapshot: SideSelectEvent = { ...event };
		const oppositeSlot: PlayerSlot = snapshot.winnerSlot === 'p1' ? 'p2' : 'p1';
		const reducedMotion =
			typeof window !== 'undefined' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches;

		activeEvent = snapshot;

		if (reducedMotion) {
			highlightSlot = snapshot.winnerSlot;
			displayP1Roll = snapshot.p1Roll ?? null;
			displayP2Roll = snapshot.p2Roll ?? null;
			phase = 'locked';
			timers.push(
				setTimeout(() => {
					phase = 'exiting';
				}, LOCK_HOLD_MS + 400)
			);
			timers.push(
				setTimeout(() => {
					activeEvent = null;
				}, LOCK_HOLD_MS + 400 + EXIT_DURATION_MS)
			);
			return;
		}

		phase = 'rolling';
		let elapsed = 0;

		for (let i = 0; i < ROLL_DELAYS_MS.length; i++) {
			const remaining = ROLL_DELAYS_MS.length - 1 - i;
			const slotAtStep: PlayerSlot = remaining % 2 === 0 ? snapshot.winnerSlot : oppositeSlot;
			const stepAtMs = elapsed;
			const fakeP1 = snapshot.p1Roll != null ? ((i * 23 + 17) % 100) + 1 : null;
			const fakeP2 = snapshot.p2Roll != null ? ((i * 37 + 41) % 100) + 1 : null;
			timers.push(
				setTimeout(() => {
					highlightSlot = slotAtStep;
					displayP1Roll = fakeP1;
					displayP2Roll = fakeP2;
				}, stepAtMs)
			);
			elapsed += ROLL_DELAYS_MS[i];
		}

		timers.push(
			setTimeout(() => {
				highlightSlot = snapshot.winnerSlot;
				displayP1Roll = snapshot.p1Roll ?? null;
				displayP2Roll = snapshot.p2Roll ?? null;
				phase = 'locked';
			}, elapsed)
		);

		timers.push(
			setTimeout(() => {
				phase = 'exiting';
			}, elapsed + LOCK_HOLD_MS)
		);

		timers.push(
			setTimeout(() => {
				activeEvent = null;
			}, elapsed + LOCK_HOLD_MS + EXIT_DURATION_MS)
		);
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
	<div class="ss-backdrop" class:exiting={phase === 'exiting'} aria-hidden="true">
		<div
			class="ss-card"
			class:is-locked={phase === 'locked'}
			class:win-p1={phase === 'locked' && winner === 'p1'}
			class:win-p2={phase === 'locked' && winner === 'p2'}
		>
			<header class="ss-top">
				<div class="ss-brand">
					<div class="ss-logo">
						<img src="/saba-mark-black.png" alt="" />
					</div>
					<div class="ss-heading">
						<span class="ss-title display">TEAM 1 SIDE SELECTION</span>
						{#if activeEvent.roundName}
							<span class="ss-sub">{activeEvent.roundName}</span>
						{/if}
					</div>
				</div>
				<div class="ss-status display">
					{phase === 'locked' ? 'TEAM 1 LOCKED' : 'DECIDING'}
				</div>
			</header>

			<div class="ss-arena">
				<!-- Player 1 -->
				<div
					class="ss-slot p1"
					class:active={highlightSlot === 'p1'}
					class:winner={phase === 'locked' && winner === 'p1'}
					class:loser={phase === 'locked' && winner !== 'p1'}
				>
					<div class="ss-slot-edge"></div>
					<div class="ss-slot-body">
						<div class="ss-avatar-wrap">
							<img src={activeEvent.p1Avatar || '/saba-mark-white.png'} alt="" class="ss-avatar" />
						</div>
						<div class="ss-name display">{activeEvent.p1Name}</div>
						{#if hasRolls}
							<div
								class="ss-roll-chip tabular"
								class:roll-win={phase === 'locked' && rollWin === 'p1'}
							>
								<span class="ss-roll-lbl">d100 ROLL</span>
								<strong class="ss-roll-val display">{displayP1Roll ?? '—'}</strong>
							</div>
						{/if}
						<div class="ss-role display" class:roll-choice={phase === 'locked' && rollWin === 'p1' && winner !== 'p1'}>
							{#if phase === 'locked'}
								{#if winner === 'p1'}
									{rollWin === 'p1' ? 'WON ROLL / CHOSE TEAM 1' : 'TEAM 1 / FIRST PICK'}
								{:else}
									{rollWin === 'p1' ? 'WON ROLL / CHOSE TEAM 2' : 'TEAM 2'}
								{/if}
							{:else}
								{highlightSlot === 'p1' ? 'CANDIDATE' : 'STANDBY'}
							{/if}
						</div>
					</div>
				</div>

				<!-- Center Divider -->
				<div class="ss-vs-col">
					<span class="ss-vs display">VS</span>
				</div>

				<!-- Player 2 -->
				<div
					class="ss-slot p2"
					class:active={highlightSlot === 'p2'}
					class:winner={phase === 'locked' && winner === 'p2'}
					class:loser={phase === 'locked' && winner !== 'p2'}
				>
					<div class="ss-slot-edge"></div>
					<div class="ss-slot-body">
						<div class="ss-avatar-wrap">
							<img src={activeEvent.p2Avatar || '/saba-mark-white.png'} alt="" class="ss-avatar" />
						</div>
						<div class="ss-name display">{activeEvent.p2Name}</div>
						{#if hasRolls}
							<div
								class="ss-roll-chip tabular"
								class:roll-win={phase === 'locked' && rollWin === 'p2'}
							>
								<span class="ss-roll-lbl">d100 ROLL</span>
								<strong class="ss-roll-val display">{displayP2Roll ?? '—'}</strong>
							</div>
						{/if}
						<div class="ss-role display" class:roll-choice={phase === 'locked' && rollWin === 'p2' && winner !== 'p2'}>
							{#if phase === 'locked'}
								{#if winner === 'p2'}
									{rollWin === 'p2' ? 'WON ROLL / CHOSE TEAM 1' : 'TEAM 1 / FIRST PICK'}
								{:else}
									{rollWin === 'p2' ? 'WON ROLL / CHOSE TEAM 2' : 'TEAM 2'}
								{/if}
							{:else}
								{highlightSlot === 'p2' ? 'CANDIDATE' : 'STANDBY'}
							{/if}
						</div>
					</div>
				</div>
			</div>

			{#if phase === 'locked' && rollWin && winRollVal != null && loseRollVal != null}
				<div class="ss-callout tabular">
					<span class="ss-callout-text">
						<strong>{activeEvent.rollWinnerName}</strong> won Dyno roll ({winRollVal} vs {loseRollVal}) and chose
						<strong>{activeEvent.rollWinnerChose === 'team2' ? 'Team 2 (Opponent First Pick)' : 'Team 1 (First Pick)'}</strong>
					</span>
				</div>
			{/if}

			<div class="ss-timer">
				{#if phase === 'locked'}
					<div class="ss-timer-fill" style:--hold={`${LOCK_HOLD_MS}ms`}></div>
				{/if}
			</div>
		</div>
	</div>
{/if}

<style>
	.ss-backdrop {
		position: absolute;
		inset: 0;
		z-index: 60;
		background: rgba(0, 0, 0, 0.82);
		display: flex;
		align-items: center;
		justify-content: center;
		pointer-events: none;
		animation: ssFadeIn 180ms var(--ease-snap) both;
	}

	.ss-backdrop.exiting {
		animation: ssFadeOut 220ms var(--ease-snap) forwards;
	}

	.ss-card {
		width: 980px;
		background: #050505;
		border: 2px solid var(--line-strong);
		box-shadow: 14px 14px 0 #ffffff;
		overflow: hidden;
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

	.ss-logo img {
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
		background: #080808;
	}

	.ss-slot {
		display: flex;
		flex-direction: column;
		background: #0a0a0a;
		opacity: 0.45;
		transition:
			opacity 90ms linear,
			background 90ms linear,
			transform 160ms var(--ease-snap);
	}

	.ss-slot.active {
		opacity: 1;
		background: #141414;
	}

	.ss-slot.winner {
		opacity: 1;
		background: #181818;
		animation: ssWinnerPulse 320ms var(--ease-snap) both;
	}

	.ss-slot.loser {
		opacity: 0.48;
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
		animation: ssTimer var(--hold, 2600ms) linear forwards;
	}

	.ss-card.win-p1 .ss-timer-fill {
		background: var(--accent-p1);
	}

	.ss-card.win-p2 .ss-timer-fill {
		background: var(--accent-p2);
	}

	@keyframes ssFadeIn {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	@keyframes ssFadeOut {
		from {
			opacity: 1;
		}
		to {
			opacity: 0;
		}
	}

	@keyframes ssPop {
		from {
			opacity: 0;
			transform: scale(0.95) translateY(14px);
		}
		to {
			opacity: 1;
			transform: scale(1) translateY(0);
		}
	}

	@keyframes ssWinnerPulse {
		0% {
			transform: scale(0.985);
		}
		55% {
			transform: scale(1.02);
		}
		100% {
			transform: scale(1);
		}
	}

	@keyframes ssTimer {
		from {
			transform: scaleX(1);
		}
		to {
			transform: scaleX(0);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.ss-backdrop,
		.ss-backdrop.exiting,
		.ss-card,
		.ss-slot.winner,
		.ss-timer-fill {
			animation: none;
		}

		.ss-slot,
		.ss-slot-edge,
		.ss-avatar-wrap {
			transition: none;
		}
	}
</style>
