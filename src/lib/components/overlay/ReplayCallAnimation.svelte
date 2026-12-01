<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { prefersReducedMotion } from '$lib/format';
	import type { ReplayCallEvent } from '$lib/types';

	let { event }: { event: ReplayCallEvent | null } = $props();

	const HOLD_MS = 4200;
	const EXIT_MS = 280;

	let activeEvent = $state<ReplayCallEvent | null>(null);
	let phase = $state<'entering' | 'exiting'>('entering');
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

		const snapshot: ReplayCallEvent = { ...event };
		const hold = prefersReducedMotion() ? HOLD_MS : HOLD_MS;
		activeEvent = snapshot;
		phase = 'entering';

		timers.push(
			setTimeout(() => {
				phase = 'exiting';
			}, hold)
		);
		timers.push(
			setTimeout(() => {
				activeEvent = null;
			}, hold + EXIT_MS)
		);
	});
</script>

{#if activeEvent}
	{@const isP1 = activeEvent.callerSlot === 'p1'}
	{@const maxPips = Math.max(1, activeEvent.replaysMax || 1)}
	{@const pipIndices = Array.from({ length: maxPips }, (_, i) => i)}
	{@const hasToBeat =
		(typeof activeEvent.toBeatAccuracy === 'number' && activeEvent.toBeatAccuracy > 0) ||
		(typeof activeEvent.toBeatScore === 'number' && activeEvent.toBeatScore > 0)}
	<div
		class="rc-backdrop"
		class:exiting={phase === 'exiting'}
		class:slot-p1={isP1}
		class:slot-p2={!isP1}
		aria-hidden="true"
	>
		<div class="rc-card">
			<div class="rc-accent-strip"></div>

			<header class="rc-top">
				<div class="rc-brand">
					<div class="rc-logo">
						<img src="/saba-mark-black.png" alt="" />
					</div>
					<div class="rc-heading">
						<span class="rc-kicker display">REPLAY CALLED</span>
						{#if activeEvent.roundName}
							<span class="rc-sub">{activeEvent.roundName}</span>
						{/if}
					</div>
				</div>
				<div class="rc-remaining-pill display tabular">
					{#if activeEvent.replaysRemaining > 0}
						REPLAYS LEFT: {activeEvent.replaysRemaining}
					{:else}
						LAST REPLAY USED
					{/if}
				</div>
			</header>

			<div class="rc-body">
				<div class="rc-avatar-shell">
					<img
						src={activeEvent.callerAvatar || '/saba-mark-white.png'}
						alt=""
						class="rc-avatar"
					/>
					<div class="rc-spin-badge">
						<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
							<path
								d="M4.5 11.5A7.5 7.5 0 1 1 6.7 17.5"
								stroke="currentColor"
								stroke-width="2.6"
								stroke-linecap="square"
							/>
							<path d="M2 8.2L4.6 12.8L8.6 9.8" fill="currentColor" />
						</svg>
					</div>
				</div>

				<div class="rc-main-info">
					<div class="rc-action-tag display">
						{isP1 ? 'PLAYER 1' : 'PLAYER 2'} CALLED A MAP REPLAY
					</div>
					<div class="rc-caller-name display">{activeEvent.callerName}</div>
					<div class="rc-pips-row">
						<span class="rc-pips-label">REPLAY QUOTA</span>
						<div class="rc-pips">
							{#each pipIndices as idx}
								<span class="rc-pip" class:avail={idx < activeEvent.replaysRemaining}></span>
							{/each}
						</div>
						<span class="rc-pips-num tabular">
							{activeEvent.replaysRemaining} / {maxPips} REMAINING
						</span>
					</div>
				</div>
			</div>

			{#if activeEvent.mapName || hasToBeat}
				<div class="rc-footer">
					<div class="rc-map-meta">
						{#if activeEvent.mapCoverUrl}
							<img src={activeEvent.mapCoverUrl} alt="" class="rc-map-cover" />
						{/if}
						<div class="rc-map-text">
							<span class="rc-map-kicker">REPLAYING MAP</span>
							<span class="rc-map-name display">{activeEvent.mapName || 'Active Map'}</span>
						</div>
					</div>
					{#if hasToBeat}
						<div class="rc-tobeat tabular">
							<span class="rc-tobeat-lbl">SCORE TO BEAT</span>
							<div class="rc-tobeat-vals">
								{#if activeEvent.toBeatAccuracy && activeEvent.toBeatAccuracy > 0}
									<strong class="display">{activeEvent.toBeatAccuracy.toFixed(2)}%</strong>
								{/if}
								{#if activeEvent.toBeatScore && activeEvent.toBeatScore > 0}
									<span class="rc-tobeat-score"
										>{activeEvent.toBeatScore.toLocaleString()}</span
									>
								{/if}
							</div>
						</div>
					{/if}
				</div>
			{/if}

			<div class="rc-timer">
				<div class="rc-timer-fill" style:--hold={`${HOLD_MS}ms`}></div>
			</div>
		</div>
	</div>
{/if}

<style>
	.rc-backdrop {
		position: absolute;
		inset: 0;
		z-index: 62;
		background: rgba(0, 0, 0, 0.84);
		display: flex;
		align-items: center;
		justify-content: center;
		pointer-events: none;
		animation: rcFadeIn 220ms var(--ease-snap) both;
	}

	.rc-backdrop.exiting {
		animation: rcFadeOut 280ms var(--ease-snap) forwards;
	}

	.rc-backdrop.slot-p1 {
		--rc-accent: var(--accent-p1);
	}

	.rc-backdrop.slot-p2 {
		--rc-accent: var(--accent-p2);
	}

	.rc-card {
		width: 960px;
		background: #050505;
		border: 2.5px solid #ffffff;
		box-shadow: 14px 14px 0 #ffffff;
		position: relative;
		overflow: hidden;
		animation: rcCardIn 420ms cubic-bezier(0.16, 1, 0.3, 1) both;
	}

	.rc-backdrop.exiting .rc-card {
		animation: rcCardOut 260ms ease-in forwards;
	}

	.rc-accent-strip {
		height: 7px;
		width: 100%;
		background: var(--rc-accent);
		transform-origin: left center;
		animation: rcBarSweep 480ms cubic-bezier(0.16, 1, 0.3, 1) both;
	}

	.rc-top {
		height: 76px;
		padding: 0 28px;
		border-bottom: 2px solid #ffffff;
		background: #000000;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 20px;
	}

	.rc-brand {
		display: flex;
		align-items: center;
		gap: 16px;
		min-width: 0;
	}

	.rc-logo {
		width: 44px;
		height: 44px;
		background: #ffffff;
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}

	.rc-logo img {
		width: 32px;
		height: auto;
		display: block;
	}

	.rc-heading {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.rc-kicker {
		font-size: 22px;
		font-weight: 900;
		letter-spacing: 0.06em;
		color: #ffffff;
	}

	.rc-sub {
		font-size: 13px;
		color: var(--ink-secondary);
	}

	.rc-remaining-pill {
		padding: 8px 16px;
		background: var(--rc-accent);
		color: #ffffff;
		font-size: 13px;
		font-weight: 900;
		letter-spacing: 0.08em;
		flex-shrink: 0;
	}

	.rc-body {
		padding: 36px 36px 34px;
		display: flex;
		align-items: center;
		gap: 32px;
		background: linear-gradient(90deg, rgba(255, 255, 255, 0.04) 0%, transparent 55%);
	}

	.rc-avatar-shell {
		position: relative;
		width: 132px;
		height: 132px;
		flex-shrink: 0;
		border: 3px solid var(--rc-accent);
		background: #141414;
		animation: rcAvatarIn 500ms cubic-bezier(0.16, 1, 0.3, 1) 100ms both;
	}

	.rc-avatar {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.rc-spin-badge {
		position: absolute;
		right: -14px;
		bottom: -14px;
		width: 46px;
		height: 46px;
		background: #ffffff;
		color: #000000;
		border: 3px solid #000000;
		display: flex;
		align-items: center;
		justify-content: center;
		animation: rcSpinPop 760ms cubic-bezier(0.16, 1, 0.3, 1) 180ms both;
	}

	.rc-spin-badge svg {
		width: 24px;
		height: 24px;
	}

	.rc-main-info {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 10px;
		animation: rcTextSlide 520ms cubic-bezier(0.16, 1, 0.3, 1) 140ms both;
	}

	.rc-action-tag {
		font-size: 14px;
		font-weight: 900;
		letter-spacing: 0.1em;
		color: var(--rc-accent);
	}

	.rc-caller-name {
		font-size: 48px;
		font-weight: 900;
		line-height: 1.05;
		color: #ffffff;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.rc-pips-row {
		display: flex;
		align-items: center;
		gap: 12px;
		margin-top: 4px;
	}

	.rc-pips-label {
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0.08em;
		color: var(--ink-muted);
	}

	.rc-pips {
		display: flex;
		gap: 6px;
	}

	.rc-pip {
		width: 22px;
		height: 10px;
		border: 1.5px solid rgba(255, 255, 255, 0.38);
		background: transparent;
	}

	.rc-pip.avail {
		background: #ffffff;
		border-color: #ffffff;
		box-shadow: inset 0 -3px 0 var(--rc-accent);
	}

	.rc-pips-num {
		font-size: 13px;
		font-weight: 700;
		color: var(--ink-secondary);
	}

	.rc-footer {
		border-top: 2px solid rgba(255, 255, 255, 0.24);
		padding: 18px 36px;
		background: #0b0b0b;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 24px;
		animation: rcTextSlide 520ms cubic-bezier(0.16, 1, 0.3, 1) 240ms both;
	}

	.rc-map-meta {
		display: flex;
		align-items: center;
		gap: 14px;
		min-width: 0;
	}

	.rc-map-cover {
		width: 52px;
		height: 52px;
		border: 2px solid #ffffff;
		object-fit: cover;
		flex-shrink: 0;
	}

	.rc-map-text {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}

	.rc-map-kicker {
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.1em;
		color: var(--ink-muted);
	}

	.rc-map-name {
		font-size: 20px;
		font-weight: 800;
		color: #ffffff;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 480px;
	}

	.rc-tobeat {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 3px;
		flex-shrink: 0;
	}

	.rc-tobeat-lbl {
		font-size: 11px;
		font-weight: 800;
		letter-spacing: 0.1em;
		color: var(--rc-accent);
	}

	.rc-tobeat-vals {
		display: flex;
		align-items: baseline;
		gap: 10px;
	}

	.rc-tobeat-vals strong {
		font-size: 24px;
		font-weight: 900;
		color: #ffffff;
	}

	.rc-tobeat-score {
		font-size: 15px;
		font-weight: 700;
		color: var(--ink-secondary);
	}

	.rc-timer {
		height: 5px;
		width: 100%;
		background: rgba(255, 255, 255, 0.16);
	}

	.rc-timer-fill {
		height: 100%;
		width: 100%;
		background: #ffffff;
		transform-origin: left center;
		animation: rcTimerDrain var(--hold) linear both;
	}

	@keyframes rcFadeIn {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	@keyframes rcFadeOut {
		from {
			opacity: 1;
		}
		to {
			opacity: 0;
		}
	}

	@keyframes rcCardIn {
		from {
			opacity: 0;
			transform: translateY(28px) scale(0.95);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}

	@keyframes rcCardOut {
		from {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
		to {
			opacity: 0;
			transform: translateY(-14px) scale(0.98);
		}
	}

	@keyframes rcBarSweep {
		from {
			transform: scaleX(0);
		}
		to {
			transform: scaleX(1);
		}
	}

	@keyframes rcAvatarIn {
		from {
			opacity: 0;
			transform: scale(0.86);
		}
		to {
			opacity: 1;
			transform: scale(1);
		}
	}

	@keyframes rcSpinPop {
		from {
			opacity: 0;
			transform: scale(0.4) rotate(-240deg);
		}
		to {
			opacity: 1;
			transform: scale(1) rotate(0deg);
		}
	}

	@keyframes rcTextSlide {
		from {
			opacity: 0;
			transform: translateX(26px);
		}
		to {
			opacity: 1;
			transform: translateX(0);
		}
	}

	@keyframes rcTimerDrain {
		from {
			transform: scaleX(1);
		}
		to {
			transform: scaleX(0);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.rc-backdrop,
		.rc-card,
		.rc-accent-strip,
		.rc-avatar-shell,
		.rc-spin-badge,
		.rc-main-info,
		.rc-footer,
		.rc-timer-fill {
			animation: none;
		}
	}
</style>
