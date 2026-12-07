<script lang="ts">
	import { onDestroy } from 'svelte';
	import { formatDuration, prefersReducedMotion } from '$lib/format';
	import type { BreakTimeoutState } from '$lib/types';
	import SabaMark from './SabaMark.svelte';

	let { timeout }: { timeout: BreakTimeoutState | null | undefined } = $props();

	let nowMs = $state(Date.now());
	let phase = $state<'hidden' | 'open' | 'closing'>('hidden');
	let shown = $state<BreakTimeoutState | null>(null);
	let timers: ReturnType<typeof setTimeout>[] = [];

	function clearTimers() {
		for (const t of timers) clearTimeout(t);
		timers = [];
	}

	function schedule(fn: () => void, ms: number) {
		timers.push(setTimeout(fn, ms));
	}

	function isBreakLive(t: BreakTimeoutState | null | undefined, now: number): boolean {
		if (!t || !t.active) return false;
		if (t.kind === 'technical' || t.endsAtMs == null) return true;
		return t.endsAtMs > now;
	}

	// Tick clock ONLY while a timed break is genuinely live or animating out (stops cleanly after expiry)
	$effect(() => {
		const timedIncoming = Boolean(
			timeout?.active && timeout.kind !== 'technical' && timeout.endsAtMs != null && timeout.endsAtMs > nowMs
		);
		const timedShown = Boolean(shown && shown.kind !== 'technical' && shown.endsAtMs != null);
		if (!timedIncoming && !timedShown) return;
		nowMs = Date.now();
		const tick = setInterval(() => {
			nowMs = Date.now();
		}, 200);
		return () => clearInterval(tick);
	});

	// Manage line -> open -> closing curtain lifecycle
	$effect(() => {
		const target = isBreakLive(timeout, nowMs) ? timeout! : null;

		if (target && target.guid !== shown?.guid) {
			clearTimers();
			shown = { ...target };
			phase = 'open';
		} else if (target && shown && target.guid === shown.guid) {
			if (
				target.endsAtMs !== shown.endsAtMs ||
				target.durationSeconds !== shown.durationSeconds ||
				target.callerName !== shown.callerName ||
				target.callerSlot !== shown.callerSlot
			) {
				shown = { ...target };
			}
		} else if (!target && shown && phase !== 'closing' && phase !== 'hidden') {
			clearTimers();
			if (prefersReducedMotion()) {
				phase = 'hidden';
				shown = null;
			} else {
				phase = 'closing';
				schedule(() => {
					phase = 'hidden';
					shown = null;
				}, 680);
			}
		}
	});

	onDestroy(() => {
		clearTimers();
	});

	const hasTimer = $derived(Boolean(shown && shown.kind !== 'technical' && shown.endsAtMs != null));

	const remainingSec = $derived(
		hasTimer && shown?.endsAtMs ? Math.max(0, Math.ceil((shown.endsAtMs - nowMs) / 1000)) : 0
	);

	const progressRatio = $derived.by(() => {
		if (!hasTimer || !shown?.endsAtMs) return 1;
		const totalMs = Math.max(1000, (shown.durationSeconds || 300) * 1000);
		const leftMs = Math.max(0, shown.endsAtMs - nowMs);
		return Math.max(0, Math.min(1, leftMs / totalMs));
	});

	const isUrgent = $derived(hasTimer && phase === 'open' && remainingSec > 0 && remainingSec <= 10);
</script>

{#if shown && phase !== 'hidden'}
	{@const isP1 = shown.kind === 'team' && shown.callerSlot === 'p1'}
	{@const isP2 = shown.kind === 'team' && shown.callerSlot === 'p2'}
	<div
		class="bt-root"
		class:phase-open={phase === 'open'}
		class:phase-closing={phase === 'closing'}
		class:accent-p1={isP1}
		class:accent-p2={isP2}
		class:accent-tech={!isP1 && !isP2}
		class:urgent={isUrgent}
		aria-live="polite"
	>
		<div class="bt-scrim"></div>

		<div class="bt-curtain">
			<div class="bt-band">
				<div class="bt-edge"></div>

				<div class="bt-left">
					<div class="bt-visual" class:is-logo={shown.kind === 'technical'}>
						{#if shown.kind === 'technical'}
							<SabaMark />
						{:else}
							<img src={shown.callerAvatar || '/saba-mark-white.png'} alt="" />
						{/if}
					</div>

					<div class="bt-copy">
						{#if shown.source === 'beatkhana'}
							<div class="bt-tags">
								<span class="bt-bk-pill">BeatKhana Sync</span>
							</div>
						{/if}

						<div class="bt-headline display">
							{#if shown.kind === 'technical'}
								Technical Break
							{:else}
								{shown.callerName} Called a Break
							{/if}
						</div>

						<div class="bt-note">
							{#if shown.kind === 'technical'}
								Match paused due to a technical issue — we will resume shortly
							{:else}
								Match paused — players will resume once the countdown finishes or both sides are ready
							{/if}
						</div>
					</div>
				</div>

				{#if hasTimer}
					<div class="bt-clock">
						<span class="bt-clock-label display">Resumes In</span>
						<div class="bt-clock-digits display tabular">{formatDuration(remainingSec)}</div>
					</div>
				{:else}
					<div class="bt-standby">
						<span class="bt-standby-label display">Stand By</span>
					</div>
				{/if}
			</div>

			<div class="bt-progress-track">
				<div class="bt-progress-fill" style:transform={`scaleX(${progressRatio})`}></div>
			</div>
		</div>
	</div>
{/if}

<style>
	.bt-root {
		position: absolute;
		inset: 0;
		z-index: 40;
		display: flex;
		align-items: center;
		justify-content: center;
		pointer-events: none;
	}

	.bt-root.accent-p1 {
		--bt-accent: var(--accent-p1);
	}

	.bt-root.accent-p2 {
		--bt-accent: var(--accent-p2);
	}

	.bt-root.accent-tech {
		--bt-accent: #ffffff;
	}

	.bt-scrim {
		position: absolute;
		inset: 0;
		background: rgba(0, 0, 0, 0.58);
		opacity: 0;
	}

	.bt-root.phase-open .bt-scrim {
		animation: btScrimIn 900ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
	}

	.bt-root.phase-closing .bt-scrim {
		animation: btScrimOut 580ms ease forwards;
	}

	.bt-curtain {
		position: relative;
		width: 1920px;
		background: var(--bg-ground);
		border-top: 3px solid var(--line-strong);
		border-bottom: 3px solid var(--line-strong);
		overflow: hidden;
		transform-origin: center center;
		will-change: transform, opacity;
	}

	.bt-root.phase-open .bt-curtain {
		animation: btCurtainOpen 1220ms cubic-bezier(0.4, 0, 0.2, 1) both;
	}

	.bt-root.phase-closing .bt-curtain {
		animation: btCurtainClose 640ms cubic-bezier(0.4, 0, 0.2, 1) both;
	}

	.bt-band {
		height: 224px;
		padding: 0 72px 0 0;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 40px;
		opacity: 0;
		transform: translateY(16px);
	}

	.bt-root.phase-open .bt-band {
		animation: btBandIn 560ms cubic-bezier(0.22, 1, 0.36, 1) 660ms both;
	}

	.bt-root.phase-closing .bt-band {
		animation: btBandOut 240ms ease both;
	}

	.bt-edge {
		width: 14px;
		height: 100%;
		background: var(--bt-accent);
		flex-shrink: 0;
	}

	.bt-left {
		display: flex;
		align-items: center;
		gap: 32px;
		min-width: 0;
		flex: 1;
		padding-left: 44px;
	}

	.bt-visual {
		width: 118px;
		height: 118px;
		border: 3px solid var(--bt-accent);
		background: var(--bg-elevated);
		overflow: hidden;
		flex-shrink: 0;
	}

	.bt-visual.is-logo {
		background: #ffffff;
		border-color: #ffffff;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 18px;
	}

	.bt-visual :global(img) {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.bt-visual.is-logo :global(img) {
		object-fit: contain;
	}

	.bt-copy {
		display: flex;
		flex-direction: column;
		gap: 10px;
		min-width: 0;
	}

	.bt-tags {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}

	.bt-bk-pill {
		border: 1.5px solid rgba(255, 255, 255, 0.28);
		color: var(--ink-secondary);
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0.08em;
		padding: 4px 10px;
	}

	.bt-headline {
		font-size: 46px;
		font-weight: 900;
		line-height: 1.05;
		color: #ffffff;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.bt-note {
		font-size: 16px;
		color: var(--ink-secondary);
	}

	.bt-clock {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 4px;
		flex-shrink: 0;
		padding-left: 36px;
		border-left: 2px solid rgba(255, 255, 255, 0.24);
	}

	.bt-clock-label {
		font-size: 13px;
		font-weight: 700;
		letter-spacing: 0.08em;
		color: var(--ink-secondary);
	}

	.bt-clock-digits {
		font-size: 86px;
		font-weight: 900;
		line-height: 0.95;
		color: #ffffff;
		min-width: 310px;
		text-align: right;
	}

	.bt-standby {
		display: flex;
		align-items: center;
		flex-shrink: 0;
		padding-left: 36px;
		border-left: 2px solid rgba(255, 255, 255, 0.24);
	}

	.bt-standby-label {
		font-size: 32px;
		font-weight: 900;
		letter-spacing: 0.12em;
		color: #ffffff;
	}

	.bt-root.urgent .bt-clock-digits {
		color: var(--ink-danger);
		animation: btUrgentPulse 1s ease-in-out infinite;
	}

	.bt-progress-track {
		height: 8px;
		width: 100%;
		background: rgba(255, 255, 255, 0.14);
	}

	.bt-progress-fill {
		height: 100%;
		width: 100%;
		background: var(--bt-accent);
		transform-origin: left center;
		transition: transform 220ms linear;
		will-change: transform;
	}

	@keyframes btScrimIn {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	@keyframes btScrimOut {
		from {
			opacity: 1;
		}
		to {
			opacity: 0;
		}
	}

	@keyframes btCurtainOpen {
		0% {
			transform: scaleX(0) scaleY(0.012);
			opacity: 0;
		}
		8% {
			transform: scaleX(0.14) scaleY(0.012);
			opacity: 1;
		}
		42% {
			transform: scaleX(1) scaleY(0.012);
			opacity: 1;
			animation-timing-function: cubic-bezier(0.22, 1, 0.36, 1);
		}
		100% {
			transform: scaleX(1) scaleY(1);
			opacity: 1;
		}
	}

	@keyframes btCurtainClose {
		0% {
			transform: scaleX(1) scaleY(1);
			opacity: 1;
		}
		62% {
			transform: scaleX(1) scaleY(0.012);
			opacity: 1;
		}
		100% {
			transform: scaleX(0) scaleY(0.012);
			opacity: 0;
		}
	}

	@keyframes btBandIn {
		from {
			opacity: 0;
			transform: translateY(16px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@keyframes btBandOut {
		from {
			opacity: 1;
			transform: translateY(0);
		}
		to {
			opacity: 0;
			transform: translateY(-6px);
		}
	}

	@keyframes btUrgentPulse {
		0%, 100% { opacity: 1; }
		50% { opacity: 0.78; }
	}

	@media (prefers-reduced-motion: reduce) {
		.bt-root,
		.bt-root * {
			animation: none !important;
			transition: none !important;
		}
		.bt-root.phase-open .bt-scrim,
		.bt-root.phase-open .bt-band {
			opacity: 1;
			transform: none;
		}
	}

	:global(.stage-root[data-theme='winter']) .bt-root.accent-tech {
		--bt-accent: var(--winter-ice);
	}

	:global(.stage-root[data-theme='winter']) .bt-curtain {
		box-shadow:
			inset 0 3px 0 var(--winter-ice),
			inset 0 -3px 0 var(--winter-ice);
	}
</style>
