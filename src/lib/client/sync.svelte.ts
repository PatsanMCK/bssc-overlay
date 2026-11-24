import { browser } from '$app/environment';
import { createDefaultState } from '$lib/defaultState';
import type { OverlayState, SceneId, TransitionStyle } from '$lib/types';

const STORAGE_KEY = 'bssc_overlay_state_v1';
const CHANNEL_NAME = 'bssc-overlay-sync-v1';

function normalizeState(parsed: Partial<OverlayState>): OverlayState {
	const base = createDefaultState();
	const maps = Array.isArray(parsed.maps)
		? parsed.maps.map((m) => ({
				...m,
				modifiers: Array.isArray(m.modifiers) ? m.modifiers : []
			}))
		: base.maps;

	return {
		...base,
		...parsed,
		p1: {
			...base.p1,
			...(parsed.p1 ?? {})
		},
		p2: {
			...base.p2,
			...(parsed.p2 ?? {})
		},
		maps,
		preview: {
			...base.preview,
			...(parsed.preview ?? {})
		},
		beatkhana: {
			...base.beatkhana,
			...(parsed.beatkhana ?? {})
		},
		gameplay: {
			...base.gameplay,
			...(parsed.gameplay ?? {}),
			replay: {
				...base.gameplay.replay,
				...(parsed.gameplay?.replay ?? {})
			},
			p1Telemetry: {
				...base.gameplay.p1Telemetry,
				...(parsed.gameplay?.p1Telemetry ?? {})
			},
			p2Telemetry: {
				...base.gameplay.p2Telemetry,
				...(parsed.gameplay?.p2Telemetry ?? {})
			}
		},
		draftFlow:
			parsed.draftFlow && Array.isArray(parsed.draftFlow.steps)
				? {
						...base.draftFlow,
						...parsed.draftFlow,
						history: Array.isArray(parsed.draftFlow.history) ? parsed.draftFlow.history : []
					}
				: base.draftFlow
	};
}

function loadPersistedState(): OverlayState {
	if (!browser) return createDefaultState();
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (raw) {
			const parsed = JSON.parse(raw) as Partial<OverlayState>;
			if (parsed && parsed.version === 1 && Array.isArray(parsed.maps) && parsed.p1 && parsed.p2) {
				return normalizeState(parsed);
			}
		}
	} catch {
		// Fall back cleanly to default state
	}
	return createDefaultState();
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function persistState(state: OverlayState) {
	if (!browser) return;
	if (persistTimer) clearTimeout(persistTimer);
	persistTimer = setTimeout(() => {
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
		} catch {
			// Ignore quota errors
		}
	}, 250);
}

export function createOverlaySync(role: 'overlay' | 'control') {
	let state = $state<OverlayState>(loadPersistedState());
	let connected = $state(false);
	let socket: WebSocket | null = null;
	let channel: BroadcastChannel | null = null;
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let disposed = false;

	function applyIncoming(next: OverlayState) {
		if (!next || next.version !== 1 || !next.p1 || !next.p2 || !Array.isArray(next.maps)) {
			return;
		}
		const normalized = normalizeState(next);
		state = normalized;
		persistState(normalized);
	}

	function broadcastState(next: OverlayState) {
		persistState(next);
		if (socket && socket.readyState === WebSocket.OPEN) {
			socket.send(JSON.stringify({ type: 'set_state', state: next }));
		}
		if (channel) {
			try {
				channel.postMessage({ type: 'state', state: next });
			} catch {
				// Ignore channel errors
			}
		}
	}

	function connect() {
		if (!browser || disposed) return;

		if (!channel && typeof BroadcastChannel !== 'undefined') {
			channel = new BroadcastChannel(CHANNEL_NAME);
			channel.onmessage = (ev) => {
				if (ev.data?.type === 'state' && ev.data.state) {
					applyIncoming(ev.data.state);
				}
			};
		}

		const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
		const wsUrl = `${protocol}//${window.location.host}/ws`;

		try {
			socket = new WebSocket(wsUrl);
		} catch {
			scheduleReconnect();
			return;
		}

		socket.onopen = () => {
			connected = true;
		};

		socket.onmessage = (event) => {
			try {
				const msg = JSON.parse(event.data);
				if (msg.type === 'state' && msg.state) {
					applyIncoming(msg.state);
				} else if (msg.type === 'request_init') {
					// Seed the server with persisted or default state
					const initial = role === 'control' ? $state.snapshot(state) : createDefaultState();
					socket?.send(JSON.stringify({ type: 'init_state', state: initial }));
				}
			} catch {
				// Ignore malformed payloads
			}
		};

		socket.onclose = () => {
			connected = false;
			socket = null;
			scheduleReconnect();
		};

		socket.onerror = () => {
			connected = false;
		};
	}

	function scheduleReconnect() {
		if (disposed || reconnectTimer) return;
		reconnectTimer = setTimeout(() => {
			reconnectTimer = null;
			connect();
		}, 1500);
	}

	function update(mutator: (draft: OverlayState) => void) {
		const clone = structuredClone($state.snapshot(state));
		mutator(clone);
		state = clone;
		broadcastState(clone);
	}

	function setScene(scene: SceneId, transitionOverride?: TransitionStyle) {
		update((draft) => {
			if (transitionOverride) {
				draft.transition = transitionOverride;
			}
			draft.scene = scene;
			draft.sceneSeq += 1;
			if (scene === 'mapend') {
				draft.mapEnd.revealSeq += 1;
			}
		});
	}

	function resetAll() {
		const fresh = createDefaultState();
		state = fresh;
		broadcastState(fresh);
	}

	function destroy() {
		disposed = true;
		if (reconnectTimer) clearTimeout(reconnectTimer);
		if (socket) socket.close();
		if (channel) channel.close();
	}

	return {
		get state() {
			return state;
		},
		get connected() {
			return connected;
		},
		connect,
		update,
		setScene,
		resetAll,
		destroy
	};
}
