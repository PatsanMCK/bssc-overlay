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
	const subtle = $derived(scene === 'picksbans');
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
		diamond: boolean;
		bucket: 0 | 1 | 2 | 3;
	}

	function createRng(seed: number) {
		let s = seed >>> 0;
		return () => {
			s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
			return s / 4294967296;
		};
	}

	function buildParticles(count: number, isSubtle: boolean): SnowFlake[] {
		const rand = createRng(0x20261207 ^ count ^ (isSubtle ? 1 : 0));
		const list: SnowFlake[] = [];
		for (let i = 0; i < count; i++) {
			const sizeRoll = rand();
			const size = sizeRoll < 0.35 ? 2 : sizeRoll < 0.75 ? 3 : sizeRoll < 0.95 ? 4 : 5;
			const icy = rand() < 0.42;
			const bright = rand() >= 0.5;
			const bucket = ((icy ? 2 : 0) + (bright ? 1 : 0)) as 0 | 1 | 2 | 3;
			list.push({
				x: rand() * 1920,
				y: rand() * 1080,
				size,
				vy: 22 + rand() * 34,
				vx: 6 + rand() * 14,
				swayAmp: 6 + rand() * 14,
				swayFreq: 0.45 + rand() * 0.75,
				phase: rand() * Math.PI * 2,
				diamond: rand() < 0.25,
				bucket
			});
		}
		return list;
	}

	function drawFlakes(
		ctx: CanvasRenderingContext2D,
		flakes: SnowFlake[],
		elapsedSec: number,
		isSubtle: boolean
	) {
		ctx.clearRect(0, 0, 1920, 1080);
		const alphas = isSubtle ? [0.28, 0.44, 0.28, 0.44] : [0.36, 0.64, 0.36, 0.64];
		const colors = ['#e6f4ff', '#e6f4ff', '#9cd6ff', '#9cd6ff'];

		for (let b = 0; b < 4; b++) {
			ctx.fillStyle = colors[b];
			ctx.globalAlpha = alphas[b];
			let hasDiamonds = false;

			for (let i = 0; i < flakes.length; i++) {
				const f = flakes[i];
				if (f.bucket !== b) continue;
				if (f.diamond) {
					hasDiamonds = true;
					continue;
				}
				const sway = Math.sin(elapsedSec * f.swayFreq + f.phase) * f.swayAmp;
				const px = Math.round(((f.x + sway) % 1920 + 1920) % 1920);
				const py = Math.round(((f.y % 1080) + 1080) % 1080);
				ctx.fillRect(px, py, f.size, f.size);
			}

			if (hasDiamonds) {
				ctx.beginPath();
				for (let i = 0; i < flakes.length; i++) {
					const f = flakes[i];
					if (f.bucket !== b || !f.diamond) continue;
					const sway = Math.sin(elapsedSec * f.swayFreq + f.phase) * f.swayAmp;
					const px = Math.round(((f.x + sway) % 1920 + 1920) % 1920);
					const py = Math.round(((f.y % 1080) + 1080) % 1080);
					const r = Math.max(2, f.size);
					ctx.moveTo(px, py - r);
					ctx.lineTo(px + r, py);
					ctx.lineTo(px, py + r);
					ctx.lineTo(px - r, py);
					ctx.closePath();
				}
				ctx.fill();
			}
		}
		ctx.globalAlpha = 1;
	}

	$effect(() => {
		const count = particleCount;
		const isSubtle = subtle;
		const canvas = canvasEl;
		if (!canvas || count <= 0) return;

		const ctx = canvas.getContext('2d');
		if (!ctx) return;

		ctx.setTransform(0.5, 0, 0, 0.5, 0, 0);
		const flakes = buildParticles(count, isSubtle);
		drawFlakes(ctx, flakes, 0, isSubtle);

		if (monitorMode || prefersReducedMotion()) {
			return;
		}

		let rafId: number | null = null;
		let lastTs = 0;
		let lastDrawTs = 0;
		let elapsedSec = 0;
		let destroyed = false;

		const step = (ts: number) => {
			if (destroyed) return;
			if (document.hidden) {
				lastTs = 0;
				rafId = null;
				return;
			}
			// Throttle snow redraws to ~30fps to save compositing budget on OBS
			if (lastDrawTs > 0 && ts - lastDrawTs < 32) {
				rafId = requestAnimationFrame(step);
				return;
			}
			lastDrawTs = ts;
			if (lastTs === 0) lastTs = ts;
			const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000));
			lastTs = ts;
			elapsedSec += dt;

			for (let i = 0; i < flakes.length; i++) {
				const f = flakes[i];
				f.x = (f.x + f.vx * dt) % 1920;
				f.y = (f.y + f.vy * dt) % 1080;
			}

			drawFlakes(ctx, flakes, elapsedSec, isSubtle);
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
		<canvas
			bind:this={canvasEl}
			width="960"
			height="540"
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

	.snow-canvas {
		position: absolute;
		inset: 0;
		width: 1920px;
		height: 1080px;
		display: block;
	}
</style>
