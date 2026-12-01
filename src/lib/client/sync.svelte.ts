import { browser } from '$app/environment';
import { CORNER_OVERLAY_SCENES, createEmptyCastersLive } from '$lib/casters';
import { VALID_CORNER_POSITIONS, normalizeCornerLayouts } from '$lib/cornerLayout';
import { createDefaultState } from '$lib/defaultState';
import { SPOTIFY_OVERLAY_SCENES, createEmptySpotifyLive } from '$lib/spotify';
import type {
	DiscordCastersLive,
	DiscordRollsLive,
	OverlayState,
	SceneId,
	SpotifyNowPlayingLive,
	TransitionStyle
} from '$lib/types';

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

function normalizeState(parsed: Partial<OverlayState>): OverlayState {
	const base = createDefaultState();
	const maps = Array.isArray(parsed.maps)
		? parsed.maps.map((m) => ({
				...m,
				modifiers: Array.isArray(m.modifiers) ? m.modifiers : []
			}))
		: base.maps;

	const baseResult = base.mapEnd.currentResult;
	const rawResult = parsed.mapEnd?.currentResult;

	return {
		...base,
		...parsed,
		p1: {
			...base.p1,
			...(parsed.p1 ?? {}),
			replaysRemaining:
				typeof parsed.p1?.replaysRemaining === 'number' && Number.isFinite(parsed.p1.replaysRemaining)
					? Math.max(0, Math.floor(parsed.p1.replaysRemaining))
					: base.p1.replaysRemaining,
			replaysMax:
				typeof parsed.p1?.replaysMax === 'number' && Number.isFinite(parsed.p1.replaysMax)
					? Math.max(1, Math.floor(parsed.p1.replaysMax))
					: base.p1.replaysMax
		},
		p2: {
			...base.p2,
			...(parsed.p2 ?? {}),
			replaysRemaining:
				typeof parsed.p2?.replaysRemaining === 'number' && Number.isFinite(parsed.p2.replaysRemaining)
					? Math.max(0, Math.floor(parsed.p2.replaysRemaining))
					: base.p2.replaysRemaining,
			replaysMax:
				typeof parsed.p2?.replaysMax === 'number' && Number.isFinite(parsed.p2.replaysMax)
					? Math.max(1, Math.floor(parsed.p2.replaysMax))
					: base.p2.replaysMax
		},
		lastReplayCallEvent: parsed.lastReplayCallEvent ?? base.lastReplayCallEvent,
		breakTimeout: {
			...base.breakTimeout,
			...(parsed.breakTimeout ?? {})
		},
		maps,
		waiting: {
			...base.waiting,
			...(parsed.waiting ?? {}),
			countdown: {
				...base.waiting.countdown,
				...(parsed.waiting?.countdown ?? {})
			}
		},
		preview: {
			...base.preview,
			...(parsed.preview ?? {})
		},
		mapEnd: {
			...base.mapEnd,
			...(parsed.mapEnd ?? {}),
			currentResult: rawResult
				? {
						...baseResult,
						...rawResult,
						modifiers: Array.isArray(rawResult.modifiers) ? rawResult.modifiers : [],
						p1: { ...baseResult.p1, ...(rawResult.p1 ?? {}) },
						p2: { ...baseResult.p2, ...(rawResult.p2 ?? {}) }
					}
				: baseResult,
			history: Array.isArray(parsed.mapEnd?.history)
				? parsed.mapEnd.history.map((h) => ({
						...baseResult,
						...h,
						modifiers: Array.isArray(h?.modifiers) ? h.modifiers : [],
						p1: { ...baseResult.p1, ...(h?.p1 ?? {}) },
						p2: { ...baseResult.p2, ...(h?.p2 ?? {}) }
					}))
				: base.mapEnd.history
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
				: base.draftFlow,
		casters: (() => {
			const rawCornerPos = parsed.casters?.cornerPosition;
			const fallbackPos =
				rawCornerPos && VALID_CORNER_POSITIONS.includes(rawCornerPos)
					? rawCornerPos
					: base.casters.cornerPosition;
			return {
				...base.casters,
				...(parsed.casters ?? {}),
				cornerPosition: fallbackPos,
				cornerLayouts: normalizeCornerLayouts(
					parsed.casters?.cornerLayouts,
					CORNER_OVERLAY_SCENES,
					fallbackPos
				),
				cornerScenes: Array.isArray(parsed.casters?.cornerScenes)
					? parsed.casters.cornerScenes
					: base.casters.cornerScenes,
				excludedUserIds: Array.isArray(parsed.casters?.excludedUserIds)
					? parsed.casters.excludedUserIds
					: base.casters.excludedUserIds
			};
		})(),
		spotify: (() => {
			const rawCornerPos = parsed.spotify?.cornerPosition;
			const fallbackPos =
				rawCornerPos && VALID_CORNER_POSITIONS.includes(rawCornerPos)
					? rawCornerPos
					: base.spotify.cornerPosition;
			return {
				...base.spotify,
				...(parsed.spotify ?? {}),
				cornerPosition: fallbackPos,
				cornerLayouts: normalizeCornerLayouts(
					parsed.spotify?.cornerLayouts,
					SPOTIFY_OVERLAY_SCENES,
					fallbackPos,
					128
				),
				cornerScenes: Array.isArray(parsed.spotify?.cornerScenes)
					? parsed.spotify.cornerScenes
					: base.spotify.cornerScenes,
				showAlbumArt:
					typeof parsed.spotify?.showAlbumArt === 'boolean'
						? parsed.spotify.showAlbumArt
						: base.spotify.showAlbumArt,
				autoPauseOnInactiveScene:
					typeof parsed.spotify?.autoPauseOnInactiveScene === 'boolean'
						? parsed.spotify.autoPauseOnInactiveScene
						: base.spotify.autoPauseOnInactiveScene,
				autoResumeOnActiveScene:
					typeof parsed.spotify?.autoResumeOnActiveScene === 'boolean'
						? parsed.spotify.autoResumeOnActiveScene
						: base.spotify.autoResumeOnActiveScene
			};
		})()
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

function stripSecrets(next: OverlayState): OverlayState {
	return {
		...next,
		beatkhana: {
			...next.beatkhana,
			hasAuthToken: Boolean(next.beatkhana.authToken || next.beatkhana.hasAuthToken),
			authToken: '',
			refreshToken: '',
			oauthClientSecret: ''
		}
	};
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
			// Preserve control-desk secrets that are intentionally stripped from wire broadcasts
			normalized.beatkhana = {
				...normalized.beatkhana,
				authToken: tokenCleared
					? ''
					: normalized.beatkhana.authToken || state.beatkhana.authToken,
				refreshToken: tokenCleared
					? ''
					: normalized.beatkhana.refreshToken || state.beatkhana.refreshToken,
				oauthClientSecret:
					normalized.beatkhana.oauthClientSecret || state.beatkhana.oauthClientSecret,
				hasRefreshToken: tokenCleared
					? false
					: normalized.beatkhana.hasRefreshToken ?? state.beatkhana.hasRefreshToken,
				hasClientSecret:
					normalized.beatkhana.hasClientSecret ?? state.beatkhana.hasClientSecret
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
			socket.send(JSON.stringify({ type: 'set_state', state: wireState }));
		} else if (channel) {
			try {
				channel.postMessage({ type: 'state', state: wireState });
			} catch {
				// Ignore channel errors
			}
		}
	}

	function handleIncomingMessage(msg: any, fromSocket: boolean) {
		if (!msg) return;
		if (msg.type === 'telemetry') {
			if (typeof msg.seq === 'number' && msg.seq !== state.sceneSeq) return;
			if (msg.p1) state.gameplay.p1Telemetry = msg.p1;
			if (msg.p2) state.gameplay.p2Telemetry = msg.p2;
		} else if (msg.type === 'state' && msg.state) {
			applyIncoming(msg.state);
			if (fromSocket) synced = true;
		} else if (msg.type === 'casters_live' && msg.live) {
			castersLive = msg.live as DiscordCastersLive;
		} else if (msg.type === 'spotify_live' && msg.live) {
			applySpotifyLive(msg.live as SpotifyNowPlayingLive);
		} else if (msg.type === 'discord_rolls' && msg.rolls) {
			discordRolls = msg.rolls as DiscordRollsLive;
		} else if (fromSocket && msg.type === 'request_init') {
			// Only the operator control desk seeds authoritative server state so OBS /overlay never clobbers saved match data
			if (role === 'control') {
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
			synced = true;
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
			synced = true;
			socket = null;
			scheduleReconnect();
		};

		socket.onerror = () => {
			connected = false;
			synced = true;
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

	function updateTelemetry(
		p1?: OverlayState['gameplay']['p1Telemetry'],
		p2?: OverlayState['gameplay']['p2Telemetry']
	) {
		if (p1) state.gameplay.p1Telemetry = p1;
		if (p2) state.gameplay.p2Telemetry = p2;
		const payload = { type: 'set_telemetry', seq: state.sceneSeq, p1: p1 ?? null, p2: p2 ?? null };
		if (socket && socket.readyState === WebSocket.OPEN) {
			socket.send(JSON.stringify(payload));
		} else if (channel) {
			try {
				channel.postMessage({ type: 'telemetry', seq: state.sceneSeq, p1: p1 ?? null, p2: p2 ?? null });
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
			if (scene === 'mapend') {
				draft.mapEnd.revealSeq += 1;
			}
		});
	}

	function resetAll(preserve?: (fresh: OverlayState) => void) {
		const fresh = createDefaultState();
		fresh.sceneSeq = (state.sceneSeq ?? 1) + 1;
		fresh.mapEnd.revealSeq = (state.mapEnd?.revealSeq ?? 1) + 1;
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
