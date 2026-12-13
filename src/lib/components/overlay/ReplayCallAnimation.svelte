<script lang="ts">
	import { createEventTrigger } from '$lib/client/eventTrigger.svelte';
	import { formatAcc, formatScore } from '$lib/format';
	import { formatReplaysLeftPill, hasReplayToBeat } from '$lib/overlayLogic';
	import type { ReplayCallEvent } from '$lib/types';
	import OverlayEventModal from './OverlayEventModal.svelte';
	import SabaMark from './SabaMark.svelte';

	let { event, synced = true }: { event: ReplayCallEvent | null; synced?: boolean } = $props();

	const HOLD_MS = 4200;
	const EXIT_MS = 280;

	let activeEvent = $state<ReplayCallEvent | null>(null);
	let phase = $state<'entering' | 'exiting'>('entering');

	createEventTrigger({
		getEvent: () => event,
		getSynced: () => synced,
		onTrigger: (ev, schedule) => {
			activeEvent = { ...ev };
			phase = 'entering';
			schedule(() => {
				phase = 'exiting';
			}, HOLD_MS);
			schedule(() => {
				activeEvent = null;
			}, HOLD_MS + EXIT_MS);
		}
	});
</script>

{#if activeEvent}
	{@const isP1 = activeEvent.callerSlot === 'p1'}
	{@const hasToBeat = hasReplayToBeat(activeEvent)}
	<OverlayEventModal
		zIndex={62}
		width={960}
		exiting={phase === 'exiting'}
		extraClass="rc-backdrop {isP1 ? 'slot-p1' : 'slot-p2'}"
	>
		<div class="rc-card-inner">
			<div class="rc-accent-strip"></div>

			<header class="rc-top">
				<div class="rc-brand">
					<div class="rc-logo">
						<SabaMark />
					</div>
					<div class="rc-heading">
						<span class="rc-kicker display">Replay Called</span>
						{#if activeEvent.roundName}
							<span class="rc-sub">{activeEvent.roundName}</span>
						{/if}
					</div>
				</div>
				<div class="rc-remaining-pill display">
					{formatReplaysLeftPill(activeEvent.replaysMax, activeEvent.replaysRemaining)}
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
					<div class="rc-caller-name display">{activeEvent.callerName}</div>
				</div>
			</div>

			{#if activeEvent.mapName || hasToBeat}
				<div class="rc-footer">
					<div class="rc-map-meta">
						{#if activeEvent.mapCoverUrl}
							<img src={activeEvent.mapCoverUrl} alt="" class="rc-map-cover" />
						{/if}
						<div class="rc-map-text">
							<span class="rc-map-kicker">Replaying Map</span>
							<span class="rc-map-name display">{activeEvent.mapName || 'Active Map'}</span>
						</div>
					</div>
					{#if hasToBeat}
						<div class="rc-tobeat tabular">
							<span class="rc-tobeat-lbl">Score to Beat</span>
							<div class="rc-tobeat-vals">
								{#if activeEvent.toBeatAccuracy && activeEvent.toBeatAccuracy > 0}
									<strong class="display">{formatAcc(activeEvent.toBeatAccuracy)}%</strong>
								{/if}
								{#if activeEvent.toBeatScore && activeEvent.toBeatScore > 0}
									<span class="rc-tobeat-score">{formatScore(activeEvent.toBeatScore)}</span>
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
	</OverlayEventModal>
{/if}

<style>
	:global(.rc-backdrop.slot-p1) {
		--rc-accent: var(--accent-p1);
		--rc-ink: var(--ink-p1);
	}

	:global(.rc-backdrop.slot-p2) {
		--rc-accent: var(--accent-p2);
		--rc-ink: var(--ink-p2);
	}

	:global(.rc-backdrop .ov-modal-card) {
		animation: rcCardIn 420ms cubic-bezier(0.16, 1, 0.3, 1) both;
	}

	:global(.rc-backdrop.exiting .ov-modal-card) {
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
		border-bottom: 2px solid var(--line-strong);
		background: var(--bg-ground);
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

	.rc-logo :global(img) {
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
		background: var(--bg-ground);
	}

	.rc-avatar-shell {
		position: relative;
		width: 132px;
		height: 132px;
		flex-shrink: 0;
		border: 3px solid var(--rc-accent);
		background: var(--bg-elevated);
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

	.rc-caller-name {
		font-size: 48px;
		font-weight: 900;
		line-height: 1.05;
		color: #ffffff;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.rc-footer {
		border-top: 2px solid rgba(255, 255, 255, 0.24);
		padding: 18px 36px;
		background: var(--bg-plate);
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
		font-weight: 700;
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
		font-weight: 700;
		letter-spacing: 0.06em;
		color: var(--rc-ink);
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
		animation: ovTimerDrain var(--hold) linear both;
	}

	@keyframes rcCardIn {
		from { opacity: 0; transform: translateY(28px) scale(0.95); }
		to { opacity: 1; transform: translateY(0) scale(1); }
	}
	@keyframes rcCardOut {
		from { opacity: 1; transform: translateY(0) scale(1); }
		to { opacity: 0; transform: translateY(-14px) scale(0.98); }
	}
	@keyframes rcBarSweep { from { transform: scaleX(0); } to { transform: scaleX(1); } }
	@keyframes rcAvatarIn { from { opacity: 0; transform: scale(0.86); } to { opacity: 1; transform: scale(1); } }
	@keyframes rcSpinPop { from { opacity: 0; transform: scale(0.4) rotate(-240deg); } to { opacity: 1; transform: scale(1) rotate(0deg); } }
	@keyframes rcTextSlide { from { opacity: 0; transform: translateX(26px); } to { opacity: 1; transform: translateX(0); } }

	@media (prefers-reduced-motion: reduce) {
		:global(.rc-backdrop),
		:global(.rc-backdrop *) {
			animation: none !important;
			transition: none !important;
		}
	}
</style>
