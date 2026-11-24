<script lang="ts">
	import type { TransitionStyle } from '$lib/types';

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
			<div class="transition-layer stinger" aria-hidden="true">
				<!-- Top and bottom stark blades slam shut -->
				<div class="blade blade-top"></div>
				<div class="blade blade-bottom"></div>

				<!-- Inverted white accent band sweeping across -->
				<div class="sweep-band"></div>

				<!-- Centerpiece BSSC Saba Frog Mark -->
				<div class="stinger-emblem">
					<div class="emblem-plate">
						<img src="/saba-mark-black.png" alt="" class="emblem-mark" />
					</div>
					<div class="emblem-wordmark display">BSSC</div>
				</div>
			</div>
		{:else if style === 'shutter'}
			<div class="transition-layer shutter" aria-hidden="true">
				<div class="shutter-panel">
					<div class="shutter-leading"></div>
					<img src="/saba-mark-white.png" alt="" class="shutter-mark" />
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
		background: #000000;
		will-change: transform;
	}

	.blade-top {
		top: 0;
		border-bottom: 4px solid #ffffff;
		animation: bladeTop 1480ms cubic-bezier(0.76, 0, 0.24, 1) forwards;
	}

	.blade-bottom {
		bottom: 0;
		border-top: 4px solid #ffffff;
		animation: bladeBottom 1480ms cubic-bezier(0.76, 0, 0.24, 1) forwards;
	}

	.sweep-band {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 2400px;
		left: -2400px;
		background: #ffffff;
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
		background: #ffffff;
		border: 4px solid #000000;
		display: flex;
		align-items: center;
		justify-content: center;
		box-shadow: 0 0 0 4px #ffffff;
	}

	.emblem-mark {
		width: 170px;
		height: auto;
		display: block;
	}

	.emblem-wordmark {
		font-size: 46px;
		font-weight: 900;
		letter-spacing: 0.16em;
		color: #ffffff;
		background: #000000;
		padding: 6px 26px 6px 32px;
		border: 3px solid #ffffff;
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
		background: #000000;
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
		background: #ffffff;
	}

	.shutter-mark {
		width: 190px;
		height: auto;
	}

	@keyframes shutterWipe {
		0% {
			transform: translateX(-2150px);
		}
		42% {
			transform: translateX(-60px);
		}
		58% {
			transform: translateX(-60px);
		}
		100% {
			transform: translateX(2050px);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.blade,
		.sweep-band,
		.stinger-emblem,
		.shutter-panel {
			animation: none;
		}
	}
</style>
