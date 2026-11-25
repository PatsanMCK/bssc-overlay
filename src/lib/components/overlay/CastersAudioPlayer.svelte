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

	const WORKLET_CODE = `
class StereoPcmRingProcessor extends AudioWorkletProcessor {
	constructor() {
		super();
		this.capacity = 48000;
		this.left = new Float32Array(this.capacity);
		this.right = new Float32Array(this.capacity);
		this.readIdx = 0;
		this.writeIdx = 0;
		this.buffered = 0;
		this.primed = false;
		this.prebufferFrames = 3840;
		this.maxFrames = 14400;
		this.gain = 0;

		this.port.onmessage = (event) => {
			const buf = event.data;
			if (!(buf instanceof ArrayBuffer)) return;
			const pcm = new Int16Array(buf);
			const frames = pcm.length >> 1;
			for (let i = 0; i < frames; i++) {
				this.left[this.writeIdx] = pcm[i * 2] / 32768;
				this.right[this.writeIdx] = pcm[i * 2 + 1] / 32768;
				this.writeIdx = (this.writeIdx + 1) % this.capacity;
				if (this.buffered < this.capacity) {
					this.buffered++;
				} else {
					this.readIdx = (this.readIdx + 1) % this.capacity;
				}
			}
			if (this.buffered > this.maxFrames) {
				const drop = this.buffered - this.prebufferFrames;
				this.readIdx = (this.readIdx + drop) % this.capacity;
				this.buffered = this.prebufferFrames;
			}
		};
	}

	process(_inputs, outputs) {
		const output = outputs[0];
		if (!output || output.length < 2) return true;
		const outL = output[0];
		const outR = output[1];
		const n = outL.length;

		if (!this.primed) {
			if (this.buffered >= this.prebufferFrames) {
				this.primed = true;
			} else {
				outL.fill(0);
				outR.fill(0);
				return true;
			}
		}

		for (let i = 0; i < n; i++) {
			if (this.buffered > 0) {
				if (this.gain < 1) this.gain = Math.min(1, this.gain + 0.004);
				outL[i] = this.left[this.readIdx] * this.gain;
				outR[i] = this.right[this.readIdx] * this.gain;
				this.readIdx = (this.readIdx + 1) % this.capacity;
				this.buffered--;
			} else {
				this.gain = 0;
				this.primed = false;
				outL[i] = 0;
				outR[i] = 0;
			}
		}
		return true;
	}
}
registerProcessor('bssc-stereo-pcm-ring', StereoPcmRingProcessor);
`;

	let socket: WebSocket | null = null;
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let audioCtx: AudioContext | null = null;
	let workletNode: AudioWorkletNode | null = null;
	let workletBlobUrl: string | null = null;
	let setupPromise: Promise<void> | null = null;
	let active = false;

	async function ensureAudioGraph() {
		if (workletNode && audioCtx) return;
		if (setupPromise) return setupPromise;
		setupPromise = (async () => {
			const ctx = new AudioContext({ sampleRate: 48000 });
			audioCtx = ctx;
			const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
			workletBlobUrl = URL.createObjectURL(blob);
			await ctx.audioWorklet.addModule(workletBlobUrl);
			if (!active) return;
			const node = new AudioWorkletNode(ctx, 'bssc-stereo-pcm-ring', {
				numberOfInputs: 0,
				numberOfOutputs: 1,
				outputChannelCount: [2]
			});
			node.connect(ctx.destination);
			workletNode = node;
			if (ctx.state === 'suspended') {
				ctx.resume().catch(() => {});
			}
		})();
		return setupPromise;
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
				if (audioCtx && audioCtx.state === 'suspended') {
					audioCtx.resume().catch(() => {});
				}
				if (workletNode) {
					const buf = event.data;
					workletNode.port.postMessage(buf, [buf]);
				}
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
		if (workletNode) {
			try {
				workletNode.disconnect();
			} catch {
				// Ignore
			}
			workletNode = null;
		}
		if (audioCtx) {
			audioCtx.close().catch(() => {});
			audioCtx = null;
		}
		if (workletBlobUrl) {
			URL.revokeObjectURL(workletBlobUrl);
			workletBlobUrl = null;
		}
		setupPromise = null;
	}

	$effect(() => {
		const shouldRun = browser && !monitorMode && enabled;
		if (shouldRun && !active) {
			active = true;
			ensureAudioGraph().catch(() => {});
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
