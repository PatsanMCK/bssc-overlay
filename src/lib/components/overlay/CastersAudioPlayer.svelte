<script lang="ts">
	import { onMount } from 'svelte';
	import { browser } from '$app/environment';

	let {
		enabled = true,
		monitorMode = false
	}: {
		enabled: boolean;
		monitorMode?: boolean;
	} = $props();

	const PCM_SAMPLE_RATE = 48000;
	const JITTER_LEAD_SEC = 0.12;
	const MAX_LEAD_SEC = 0.45;
	const FADE_IN_FRAMES = 144;

	let socket: WebSocket | null = null;
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let audioCtx: AudioContext | null = null;
	let nextPlayTime = 0;
	let active = false;

	function ensureAudioContext() {
		if (!browser) return null;
		if (!audioCtx) {
			try {
				audioCtx = new AudioContext({ sampleRate: PCM_SAMPLE_RATE });
			} catch {
				audioCtx = new AudioContext();
			}
			nextPlayTime = 0;
		}
		if (audioCtx.state === 'suspended') {
			audioCtx.resume().catch(() => {});
		}
		return audioCtx;
	}

	function schedulePcmFrame(buffer: ArrayBuffer) {
		const ctx = ensureAudioContext();
		if (!ctx || ctx.state !== 'running') return;

		const pcm = new Int16Array(buffer);
		const frames = pcm.length >> 1;
		if (frames <= 0) return;

		const audioBuf = ctx.createBuffer(2, frames, PCM_SAMPLE_RATE);
		const left = audioBuf.getChannelData(0);
		const right = audioBuf.getChannelData(1);

		for (let i = 0; i < frames; i++) {
			left[i] = pcm[i * 2] / 32768;
			right[i] = pcm[i * 2 + 1] / 32768;
		}

		const now = ctx.currentTime;
		const needsReanchor = nextPlayTime < now + 0.015 || nextPlayTime > now + MAX_LEAD_SEC;
		if (needsReanchor) {
			nextPlayTime = now + JITTER_LEAD_SEC;
			const fadeLen = Math.min(FADE_IN_FRAMES, frames);
			for (let i = 0; i < fadeLen; i++) {
				const k = i / fadeLen;
				left[i] *= k;
				right[i] *= k;
			}
		}

		const src = ctx.createBufferSource();
		src.buffer = audioBuf;
		src.connect(ctx.destination);
		src.start(nextPlayTime);
		nextPlayTime += audioBuf.duration;
	}

	function connectSocket() {
		if (!browser || !active || socket) return;
		const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
		const wsUrl = `${protocol}//${window.location.host}/ws?audio=1`;
		try {
			const ws = new WebSocket(wsUrl);
			ws.binaryType = 'arraybuffer';
			socket = ws;

			ws.onmessage = (event) => {
				if (!active || !(event.data instanceof ArrayBuffer)) return;
				schedulePcmFrame(event.data);
			};

			ws.onclose = () => {
				if (socket === ws) socket = null;
				if (active && !reconnectTimer) {
					reconnectTimer = setTimeout(() => {
						reconnectTimer = null;
						connectSocket();
					}, 1500);
				}
			};

			ws.onerror = () => {
				// Reconnect handled by onclose
			};
		} catch {
			// Ignore
		}
	}

	function stopAll() {
		active = false;
		nextPlayTime = 0;
		if (reconnectTimer) {
			clearTimeout(reconnectTimer);
			reconnectTimer = null;
		}
		if (socket) {
			try {
				socket.close();
			} catch {
				// Ignore
			}
			socket = null;
		}
		if (audioCtx) {
			audioCtx.close().catch(() => {});
			audioCtx = null;
		}
	}

	$effect(() => {
		const shouldRun = browser && !monitorMode && enabled;
		if (shouldRun && !active) {
			active = true;
			ensureAudioContext();
			connectSocket();
		} else if (!shouldRun && active) {
			stopAll();
		}
	});

	onMount(() => {
		const unlock = () => {
			if (audioCtx && audioCtx.state === 'suspended') {
				audioCtx.resume().catch(() => {});
			}
		};
		window.addEventListener('pointerdown', unlock, { passive: true });
		window.addEventListener('keydown', unlock, { passive: true });
		return () => {
			window.removeEventListener('pointerdown', unlock);
			window.removeEventListener('keydown', unlock);
			stopAll();
		};
	});
</script>
