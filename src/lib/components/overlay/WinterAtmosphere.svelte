<script lang="ts">
	import { prefersReducedMotion } from '$lib/format';
	import type { SceneId } from '$lib/types';

	let {
		scene,
		monitorMode = false
	}: {
		scene: SceneId;
		monitorMode?: boolean;
	} = $props();

	const showFrostFrame = $derived(scene !== 'gameplay' && scene !== 'preview');
	const particleCount = $derived.by(() => {
		if (scene === 'gameplay' || scene === 'preview') return 0;
		const base = scene === 'picksbans' ? 42 : 96;
		return monitorMode ? Math.round(base * 0.75) : base;
	});

	let canvasEl = $state<HTMLCanvasElement | null>(null);

	interface SnowFlake {
		x: number;
		y: number;
		size: number;
		vy: number;
		vx: number;
		swayAmp: number;
		swayFreq: number;
		phase: number;
		alpha: number;
		diamond: boolean;
		icy: boolean;
	}

	function createRng(seed: number) {
		let s = seed >>> 0;
		return () => {
			s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
			return s / 4294967296;
		};
	}

	function buildParticles(count: number, subtle: boolean): SnowFlake[] {
		const rand = createRng(0x20261207 ^ count);
		const list: SnowFlake[] = [];
		const minAlpha = subtle ? 0.22 : 0.28;
		const maxAlpha = subtle ? 0.48 : 0.72;
		for (let i = 0; i < count; i++) {
			const sizeRoll = rand();
			const size = sizeRoll < 0.35 ? 2 : sizeRoll < 0.75 ? 3 : sizeRoll < 0.95 ? 4 : 5;
			list.push({
				x: rand() * 1920,
				y: rand() * 1080,
				size,
				vy: 22 + rand() * 34,
				vx: 6 + rand() * 14,
				swayAmp: 6 + rand() * 14,
				swayFreq: 0.45 + rand() * 0.75,
				phase: rand() * Math.PI * 2,
				alpha: minAlpha + rand() * (maxAlpha - minAlpha),
				diamond: rand() < 0.25,
				icy: rand() < 0.42
			});
		}
		return list;
	}

	function drawFlakes(ctx: CanvasRenderingContext2D, flakes: SnowFlake[], elapsedSec: number) {
		ctx.clearRect(0, 0, 1920, 1080);
		for (let i = 0; i < flakes.length; i++) {
			const f = flakes[i];
			const sway = Math.sin(elapsedSec * f.swayFreq + f.phase) * f.swayAmp;
			const px = Math.round(((f.x + sway) % 1920 + 1920) % 1920);
			const py = Math.round(((f.y % 1080) + 1080) % 1080);

			ctx.globalAlpha = f.alpha;
			ctx.fillStyle = f.icy ? '#9cd6ff' : '#e6f4ff';

			if (f.diamond) {
				const r = Math.max(2, f.size);
				ctx.beginPath();
				ctx.moveTo(px, py - r);
				ctx.lineTo(px + r, py);
				ctx.lineTo(px, py + r);
				ctx.lineTo(px - r, py);
				ctx.closePath();
				ctx.fill();
			} else {
				ctx.fillRect(px, py, f.size, f.size);
			}
		}
		ctx.globalAlpha = 1;
	}

	$effect(() => {
		const count = particleCount;
		const canvas = canvasEl;
		if (!canvas || count <= 0) return;

		const ctx = canvas.getContext('2d');
		if (!ctx) return;

		const subtle = scene === 'picksbans';
		const flakes = buildParticles(count, subtle);
		drawFlakes(ctx, flakes, 0);

		if (prefersReducedMotion()) {
			return;
		}

		let rafId: number | null = null;
		let lastTs = 0;
		let elapsedSec = 0;
		let destroyed = false;

		const step = (ts: number) => {
			if (destroyed) return;
			if (document.hidden) {
				lastTs = 0;
				rafId = null;
				return;
			}
			if (lastTs === 0) lastTs = ts;
			const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000));
			lastTs = ts;
			elapsedSec += dt;

			for (let i = 0; i < flakes.length; i++) {
				const f = flakes[i];
				f.x = (f.x + f.vx * dt) % 1920;
				f.y = (f.y + f.vy * dt) % 1080;
			}

			drawFlakes(ctx, flakes, elapsedSec);
			rafId = requestAnimationFrame(step);
		};

		const onVisibilityChange = () => {
			if (destroyed) return;
			if (document.hidden) {
				if (rafId !== null) {
					cancelAnimationFrame(rafId);
					rafId = null;
				}
				lastTs = 0;
			} else if (rafId === null) {
				lastTs = 0;
				rafId = requestAnimationFrame(step);
			}
		};

		document.addEventListener('visibilitychange', onVisibilityChange);
		if (!document.hidden) {
			rafId = requestAnimationFrame(step);
		}

		return () => {
			destroyed = true;
			document.removeEventListener('visibilitychange', onVisibilityChange);
			if (rafId !== null) {
				cancelAnimationFrame(rafId);
			}
			ctx.clearRect(0, 0, 1920, 1080);
		};
	});
</script>

<div class="winter-atmosphere" aria-hidden="true">
	<div class="rime-hairline"></div>

	{#if showFrostFrame}
		<div class="frost-tick tl"></div>
		<div class="frost-tick tr"></div>
		<div class="frost-tick bl"></div>
		<div class="frost-tick br"></div>
		<canvas
			bind:this={canvasEl}
			width="1920"
			height="1080"
			class="snow-canvas"
		></canvas>
	{/if}
</div>

<style>
	.winter-atmosphere {
		position: absolute;
		inset: 0;
		pointer-events: none;
		z-index: 25;
		overflow: hidden;
	}

	.rime-hairline {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		height: 2px;
		background: linear-gradient(
			90deg,
			transparent 0%,
			var(--winter-ice, #9cd6ff) 16%,
			var(--line-strong, #d8ecff) 50%,
			var(--winter-ice, #9cd6ff) 84%,
			transparent 100%
		);
	}

	.frost-tick {
		position: absolute;
		width: 14px;
		height: 14px;
		opacity: 0.65;
		border-color: var(--winter-ice, #9cd6ff);
		border-style: solid;
		border-width: 0;
	}

	.frost-tick.tl {
		top: 10px;
		left: 10px;
		border-top-width: 2px;
		border-left-width: 2px;
	}

	.frost-tick.tr {
		top: 10px;
		right: 10px;
		border-top-width: 2px;
		border-right-width: 2px;
	}

	.frost-tick.bl {
		bottom: 10px;
		left: 10px;
		border-bottom-width: 2px;
		border-left-width: 2px;
	}

	.frost-tick.br {
		bottom: 10px;
		right: 10px;
		border-bottom-width: 2px;
		border-right-width: 2px;
	}

	.snow-canvas {
		position: absolute;
		inset: 0;
		width: 1920px;
		height: 1080px;
		display: block;
	}
</style>
