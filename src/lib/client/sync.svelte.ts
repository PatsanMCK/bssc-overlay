import { browser } from '$app/environment';
import { createEmptyCastersLive } from '$lib/casters';
import { createDefaultState } from '$lib/defaultState';
import { createEmptySpotifyLive } from '$lib/spotify';
import { normalizeState, stripSecrets } from '$lib/stateNormalize';
import type {
	DiscordCastersLive,
	DiscordRollsLive,
	OverlayState,
	SceneId,
	SpotifyNowPlayingLive,
	TransitionStyle
} from '$lib/types';

export { normalizeState, stripSecrets };

function createEmptyDiscordRolls(): DiscordRollsLive {
	return {
		enabled: false,
		configured: false,
		status: 'disabled',
		error: null,
		channelId: null,
		p1Roll: null,
		p2Roll: null,
		unmatched: [],
		missingContentIntent: false,
		updatedAtMs: 0
	};
}

const STORAGE_KEY = 'bssc_overlay_state_v1';
const CHANNEL_NAME = 'bssc-overlay-sync-v1';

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

export function createOverlaySync(role: 'overlay' | 'control') {
	let state = $state<OverlayState>(loadPersistedState());
	let castersLive = $state<DiscordCastersLive>(createEmptyCastersLive());
	let spotifyLive = $state<SpotifyNowPlayingLive>(createEmptySpotifyLive());
	let discordRolls = $state<DiscordRollsLive>(createEmptyDiscordRolls());
	let lastSpotifyFetchedAt = 0;
	let connected = $state(false);
	let synced = $state(false);
	let socket: WebSocket | null = null;
	let channel: BroadcastChannel | null = null;
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let persistTimer: ReturnType<typeof setTimeout> | null = null;
	let pendingPersist: OverlayState | null = null;
	let dirtyWhileDisconnected = false;
	let disposed = false;

	function flushPersist() {
		if (!pendingPersist || !browser || role !== 'control') return;
		const snapshot = pendingPersist;
		pendingPersist = null;
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
		} catch {
			// Ignore quota errors
		}
	}

	function persistState(next: OverlayState) {
		if (!browser || role !== 'control') return;
		pendingPersist = next;
		if (persistTimer) clearTimeout(persistTimer);
		persistTimer = setTimeout(() => {
			persistTimer = null;
			flushPersist();
		}, 250);
	}

	function applyIncoming(next: OverlayState) {
		if (!next || next.version !== 1 || !next.p1 || !next.p2 || !Array.isArray(next.maps)) {
			return;
		}
		const normalized = normalizeState(next);
		if (role === 'control') {
			const tokenCleared = next.beatkhana?.hasAuthToken === false;
			const secretCleared = next.beatkhana?.hasClientSecret === false;
			// Preserve control-desk secrets that are intentionally stripped from wire broadcasts
			normalized.beatkhana = {
				...normalized.beatkhana,
				authToken: tokenCleared
					? ''
					: normalized.beatkhana.authToken || state.beatkhana.authToken,
				refreshToken: tokenCleared
					? ''
					: normalized.beatkhana.refreshToken || state.beatkhana.refreshToken,
				oauthClientSecret: secretCleared
					? ''
					: normalized.beatkhana.oauthClientSecret || state.beatkhana.oauthClientSecret,
				hasRefreshToken: tokenCleared
					? false
					: normalized.beatkhana.hasRefreshToken ?? state.beatkhana.hasRefreshToken,
				hasClientSecret: secretCleared
					? false
					: normalized.beatkhana.hasClientSecret ?? state.beatkhana.hasClientSecret
			};
		}
		state = normalized;
		if (role === 'control') {
			persistState(stripSecrets(normalized));
		}
	}

	function broadcastState(next: OverlayState) {
		const wireState = stripSecrets(next);
		persistState(wireState);
		if (socket && socket.readyState === WebSocket.OPEN) {
			dirtyWhileDisconnected = false;
			socket.send(JSON.stringify({ type: 'set_state', state: wireState }));
		} else {
			if (role === 'control' && synced) {
				dirtyWhileDisconnected = true;
			}
			if (channel) {
				try {
					channel.postMessage({ type: 'state', state: wireState });
				} catch {
					// Ignore channel errors
				}
			}
		}
	}

	function handleIncomingMessage(msg: any, fromSocket: boolean) {
		if (!msg) return;
		if (msg.type === 'telemetry') {
			if (typeof msg.seq === 'number' && msg.seq !== state.sceneSeq) return;
			if (typeof msg.mapId === 'string' && msg.mapId && state.activeMapId && msg.mapId !== state.activeMapId) {
				return;
			}
			if (msg.p1) state.gameplay.p1Telemetry = msg.p1;
			if (msg.p2) state.gameplay.p2Telemetry = msg.p2;
		} else if (msg.type === 'state' && msg.state) {
			if (fromSocket && role === 'control' && dirtyWhileDisconnected) {
				// Local operator edits were made during a WS drop; push authoritative state instead of reverting
				dirtyWhileDisconnected = false;
				broadcastState($state.snapshot(state));
				synced = true;
				return;
			}
			applyIncoming(msg.state);
			if (fromSocket) {
				synced = true;
			} else if (role === 'control' && !connected && synced) {
				dirtyWhileDisconnected = true;
			}
		} else if (msg.type === 'casters_live' && msg.live) {
			castersLive = msg.live as DiscordCastersLive;
		} else if (msg.type === 'spotify_live' && msg.live) {
			applySpotifyLive(msg.live as SpotifyNowPlayingLive);
		} else if (msg.type === 'discord_rolls' && msg.rolls) {
			discordRolls = msg.rolls as DiscordRollsLive;
		} else if (fromSocket && msg.type === 'request_init') {
			// Only the operator control desk seeds authoritative server state so OBS /overlay never clobbers saved match data
			if (role === 'control') {
				dirtyWhileDisconnected = false;
				const initial = stripSecrets($state.snapshot(state));
				socket?.send(JSON.stringify({ type: 'init_state', state: initial }));
			}
			synced = true;
		}
	}

	function connect() {
		if (!browser || disposed) return;

		if (!channel && typeof BroadcastChannel !== 'undefined') {
			channel = new BroadcastChannel(CHANNEL_NAME);
			channel.onmessage = (ev) => handleIncomingMessage(ev.data, false);
		}

		const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
		const wsPath = role === 'control' ? '/control/ws' : '/ws';
		const wsUrl = `${protocol}//${window.location.host}${wsPath}`;

		try {
			socket = new WebSocket(wsUrl);
		} catch {
			if (role === 'control') synced = true;
			scheduleReconnect();
			return;
		}

		socket.onopen = () => {
			connected = true;
		};

		socket.onmessage = (event) => {
			try {
				handleIncomingMessage(JSON.parse(event.data), true);
			} catch {
				// Ignore malformed payloads
			}
		};

		socket.onclose = () => {
			connected = false;
			if (role === 'control') synced = true;
			socket = null;
			scheduleReconnect();
		};

		socket.onerror = () => {
			connected = false;
			if (role === 'control') synced = true;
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
		// $state.snapshot(state) already returns a fresh detached deep clone — no second structuredClone needed
		const clone = $state.snapshot(state) as OverlayState;
		mutator(clone);
		state = clone;
		broadcastState(clone);
	}

	function updateTelemetry(
		p1?: OverlayState['gameplay']['p1Telemetry'],
		p2?: OverlayState['gameplay']['p2Telemetry']
	) {
		if (p1) state.gameplay.p1Telemetry = p1;
		if (p2) state.gameplay.p2Telemetry = p2;
		const payload = {
			type: 'set_telemetry',
			seq: state.sceneSeq,
			mapId: state.activeMapId ?? null,
			p1: p1 ?? null,
			p2: p2 ?? null
		};
		if (socket && socket.readyState === WebSocket.OPEN) {
			socket.send(JSON.stringify(payload));
		} else if (channel) {
			try {
				channel.postMessage({
					type: 'telemetry',
					seq: state.sceneSeq,
					mapId: state.activeMapId ?? null,
					p1: p1 ?? null,
					p2: p2 ?? null
				});
			} catch {
				// Ignore channel errors
			}
		}
	}

	function setScene(scene: SceneId, transitionOverride?: TransitionStyle) {
		update((draft) => {
			if (transitionOverride) {
				draft.transition = transitionOverride;
			}
			draft.scene = scene;
			draft.sceneSeq += 1;
		});
	}

	function resetAll(preserve?: (fresh: OverlayState) => void) {
		const fresh = createDefaultState();
		fresh.sceneSeq = (state.sceneSeq ?? 1) + 1;
		preserve?.(fresh);
		state = fresh;
		broadcastState(fresh);
	}

	function applySpotifyLive(live: SpotifyNowPlayingLive) {
		const fetchedAt = Number(live?.fetchedAtMs || 0);
		const clientReceivedAtMs =
			fetchedAt !== lastSpotifyFetchedAt || !spotifyLive.clientReceivedAtMs
				? Date.now()
				: spotifyLive.clientReceivedAtMs;
		lastSpotifyFetchedAt = fetchedAt;
		spotifyLive = {
			...live,
			clientReceivedAtMs
		};
	}

	function publishCastersLive(live: DiscordCastersLive) {
		castersLive = live;
		if (socket && socket.readyState === WebSocket.OPEN) {
			socket.send(JSON.stringify({ type: 'set_casters_live', live }));
		} else if (channel) {
			try {
				channel.postMessage({ type: 'casters_live', live });
			} catch {
				// Ignore channel errors
			}
		}
	}

	function destroy() {
		disposed = true;
		if (reconnectTimer) clearTimeout(reconnectTimer);
		if (persistTimer) {
			clearTimeout(persistTimer);
			persistTimer = null;
		}
		flushPersist();
		if (socket) socket.close();
		if (channel) channel.close();
	}

	return {
		get state() {
			return state;
		},
		get castersLive() {
			return castersLive;
		},
		get spotifyLive() {
			return spotifyLive;
		},
		get discordRolls() {
			return discordRolls;
		},
		get connected() {
			return connected;
		},
		get synced() {
			return synced;
		},
		connect,
		update,
		updateTelemetry,
		setScene,
		resetAll,
		publishCastersLive,
		setSpotifyLive: applySpotifyLive,
		setDiscordRolls(next: DiscordRollsLive) {
			discordRolls = next;
		},
		destroy
	};
}
