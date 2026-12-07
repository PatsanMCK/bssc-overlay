<script lang="ts">
	import type { TransitionStyle } from '$lib/types';
	import SabaMark from './SabaMark.svelte';

	let {
		active,
		style,
		keySeq
	}: {
		active: boolean;
		style: TransitionStyle;
		keySeq: number;
	} = $props();
</script>

{#if active && style !== 'cut'}
	{#key keySeq}
		{#if style === 'stinger'}
			<div class="transition-layer" aria-hidden="true">
				<!-- Top and bottom stark blades slam shut -->
				<div class="blade blade-top"></div>
				<div class="blade blade-bottom"></div>

				<!-- Inverted white accent band sweeping across -->
				<div class="sweep-band"></div>

				<!-- Centerpiece BSSC Saba Frog Mark -->
				<div class="stinger-emblem">
					<div class="emblem-plate">
						<SabaMark class="emblem-mark" />
					</div>
					<div class="emblem-wordmark display">BSSC</div>
				</div>
			</div>
		{:else if style === 'shutter'}
			<div class="transition-layer" aria-hidden="true">
				<div class="shutter-panel">
					<div class="shutter-leading"></div>
					<SabaMark variant="light" class="shutter-mark" />
				</div>
			</div>
		{/if}
	{/key}
{/if}

<style>
	.transition-layer {
		position: absolute;
		inset: 0;
		width: 1920px;
		height: 1080px;
		z-index: 999;
		pointer-events: none;
		overflow: hidden;
	}

	/* === SABA STINGER (1480ms total; fully covered 560ms..920ms) === */
	.blade {
		position: absolute;
		left: 0;
		right: 0;
		height: 550px;
		background: var(--bg-ground);
		will-change: transform;
	}

	.blade-top {
		top: 0;
		border-bottom: 4px solid var(--line-strong);
		animation: bladeTop 1480ms cubic-bezier(0.76, 0, 0.24, 1) forwards;
	}

	.blade-bottom {
		bottom: 0;
		border-top: 4px solid var(--line-strong);
		animation: bladeBottom 1480ms cubic-bezier(0.76, 0, 0.24, 1) forwards;
	}

	.sweep-band {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 2400px;
		left: -2400px;
		background: var(--bg-invert);
		transform: skewX(-18deg);
		animation: sweepFlash 1480ms cubic-bezier(0.7, 0, 0.3, 1) forwards;
	}

	.stinger-emblem {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 20px;
		animation: emblemPop 1480ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
	}

	.emblem-plate {
		width: 250px;
		height: 250px;
		background: var(--bg-invert);
		border: 4px solid var(--bg-ground);
		display: flex;
		align-items: center;
		justify-content: center;
		box-shadow: 0 0 0 4px var(--bg-invert);
	}

	.emblem-plate :global(.emblem-mark) {
		width: 170px;
		height: auto;
		display: block;
	}

	.emblem-wordmark {
		font-size: 46px;
		font-weight: 900;
		letter-spacing: 0.16em;
		color: var(--ink-primary);
		background: var(--bg-ground);
		padding: 6px 26px 6px 32px;
		border: 3px solid var(--line-strong);
	}

	@keyframes bladeTop {
		0% {
			transform: translateY(-105%);
		}
		36% {
			transform: translateY(0%);
		}
		62% {
			transform: translateY(0%);
		}
		100% {
			transform: translateY(-105%);
		}
	}

	@keyframes bladeBottom {
		0% {
			transform: translateY(105%);
		}
		36% {
			transform: translateY(0%);
		}
		62% {
			transform: translateY(0%);
		}
		100% {
			transform: translateY(105%);
		}
	}

	@keyframes sweepFlash {
		0% {
			transform: translateX(0) skewX(-18deg);
			opacity: 1;
		}
		34% {
			transform: translateX(2100px) skewX(-18deg);
			opacity: 1;
		}
		64% {
			transform: translateX(2700px) skewX(-18deg);
			opacity: 1;
		}
		100% {
			transform: translateX(4800px) skewX(-18deg);
			opacity: 0;
		}
	}

	@keyframes emblemPop {
		0% {
			opacity: 0;
			transform: scale(0.78);
		}
		22% {
			opacity: 0;
			transform: scale(0.84);
		}
		40% {
			opacity: 1;
			transform: scale(1);
		}
		64% {
			opacity: 1;
			transform: scale(1.03);
		}
		82% {
			opacity: 0;
			transform: scale(1.1);
		}
		100% {
			opacity: 0;
			transform: scale(1.14);
		}
	}

	/* === SHUTTER WIPE (1080ms total; covered 450ms..630ms) === */
	.shutter-panel {
		position: absolute;
		inset: 0;
		width: 2100px;
		background: var(--bg-ground);
		display: flex;
		align-items: center;
		justify-content: center;
		animation: shutterWipe 1080ms cubic-bezier(0.76, 0, 0.24, 1) forwards;
	}

	.shutter-leading {
		position: absolute;
		top: 0;
		bottom: 0;
		right: 0;
		width: 36px;
		background: var(--bg-invert);
	}

	.shutter-panel :global(.shutter-mark) {
		width: 190px;
		height: auto;
	}

	@keyframes shutterWipe {
		0% { transform: translateX(-2150px); }
		42%, 58% { transform: translateX(-60px); }
		100% { transform: translateX(2050px); }
	}

	@media (prefers-reduced-motion: reduce) {
		.blade-top,
		.blade-bottom,
		.sweep-band,
		.stinger-emblem,
		.shutter-panel {
			animation-duration: 1ms !important;
		}
	}

	:global(.stage-root[data-theme='winter']) .blade-top {
		box-shadow: 0 4px 0 var(--winter-ice);
	}

	:global(.stage-root[data-theme='winter']) .blade-bottom {
		box-shadow: 0 -4px 0 var(--winter-ice);
	}

	:global(.stage-root[data-theme='winter']) .sweep-band {
		background: linear-gradient(
			90deg,
			var(--bg-invert) 0 74%,
			var(--winter-ice) 74% 86%,
			var(--bg-invert) 86% 100%
		);
	}

	:global(.stage-root[data-theme='winter']) .emblem-plate {
		background: var(--bg-invert);
		border-color: var(--bg-ground);
		box-shadow:
			0 0 0 4px var(--bg-invert),
			12px 12px 0 4px var(--winter-ice);
	}

	:global(.stage-root[data-theme='winter']) .emblem-wordmark {
		background: var(--bg-ground);
		border-color: var(--winter-ice);
		color: var(--ink-primary);
	}

	:global(.stage-root[data-theme='winter']) .shutter-leading {
		background: var(--bg-invert);
		box-shadow: -14px 0 0 var(--winter-ice);
	}
</style>
