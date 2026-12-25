import { untrack } from 'svelte';
import { browser } from '$app/environment';
import { createEmptyCastersLive } from '$lib/casters';
import { createDefaultState } from '$lib/defaultState';
import { sanitizeMediaUrl } from '$lib/mediaUrl';
import { createEmptySpotifyLive } from '$lib/spotify';
import { normalizeState, normalizeTelemetry, stripSecrets } from '$lib/stateNormalize';
import type {
	DiscordCasterMember,
	DiscordCastersLive,
	DiscordRollEntry,
	DiscordRollsLive,
	OverlayState,
	PlayerSlot,
	SceneId,
	SpotifyNowPlayingLive,
	SpotifyTrackInfo,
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
const VALID_CASTER_STATUSES = new Set<DiscordCastersLive['status']>([
	'disabled',
	'connecting',
	'ready',
	'voice_connected',
	'error'
]);
const VALID_SPOTIFY_STATUSES = new Set<SpotifyNowPlayingLive['status']>([
	'disabled',
	'unauthenticated',
	'idle',
	'playing',
	'paused',
	'error'
]);
const VALID_ROLLS_STATUSES = new Set<DiscordRollsLive['status']>(['disabled', 'watching', 'error']);

const isPlainObj = (v: unknown): v is Record<string, unknown> =>
	Boolean(v && typeof v === 'object' && !Array.isArray(v));

const clipStr = (v: unknown, fb = '', maxLen = 256): string =>
	typeof v === 'string' ? (v.length > maxLen ? v.slice(0, maxLen) : v) : fb;

const nullableStr = (v: unknown, maxLen = 256): string | null =>
	typeof v === 'string' && v.length > 0 ? (v.length > maxLen ? v.slice(0, maxLen) : v) : null;

const finiteNonNegInt = (v: unknown, fb = 0): number =>
	typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fb;

function normalizeCastersLive(raw: unknown): DiscordCastersLive | null {
	if (!isPlainObj(raw)) return null;
	const status =
		typeof raw.status === 'string' &&
		VALID_CASTER_STATUSES.has(raw.status as DiscordCastersLive['status'])
			? (raw.status as DiscordCastersLive['status'])
			: 'disabled';
	const members: DiscordCasterMember[] = [];
	if (Array.isArray(raw.members)) {
		for (let i = 0; i < raw.members.length && members.length < 64; i++) {
			const m = raw.members[i];
			if (!isPlainObj(m)) continue;
			const id = clipStr(m.id, '', 128);
			if (!id) continue;
			members.push({
				id,
				username: clipStr(m.username, '', 128),
				displayName: clipStr(m.displayName, 'Caster', 128),
				avatarUrl: sanitizeMediaUrl(m.avatarUrl, '/saba-mark-white.png', {
					allowRasterDataUri: true
				}),
				selfMute: Boolean(m.selfMute),
				selfDeaf: Boolean(m.selfDeaf),
				serverMute: Boolean(m.serverMute),
				serverDeaf: Boolean(m.serverDeaf),
				speaking: Boolean(m.speaking),
				inChannel: m.inChannel !== false
			});
		}
	}
	return {
		configured: Boolean(raw.configured),
		enabled: Boolean(raw.enabled),
		joinVoice: Boolean(raw.joinVoice),
		status,
		error: nullableStr(raw.error, 512),
		botTag: nullableStr(raw.botTag, 128),
		guildId: nullableStr(raw.guildId, 64),
		guildName: nullableStr(raw.guildName, 160),
		channelId: nullableStr(raw.channelId, 64),
		channelName: nullableStr(raw.channelName, 160),
		members,
		updatedAtMs: finiteNonNegInt(raw.updatedAtMs, 0)
	};
}

function normalizeSpotifyLive(raw: unknown): SpotifyNowPlayingLive | null {
	if (!isPlainObj(raw)) return null;
	const status =
		typeof raw.status === 'string' &&
		VALID_SPOTIFY_STATUSES.has(raw.status as SpotifyNowPlayingLive['status'])
			? (raw.status as SpotifyNowPlayingLive['status'])
			: 'disabled';
	let track: SpotifyTrackInfo | null = null;
	if (isPlainObj(raw.track)) {
		const t = raw.track;
		track = {
			id: clipStr(t.id, '', 128),
			title: clipStr(t.title, '', 240),
			artists: clipStr(t.artists, '', 240),
			album: clipStr(t.album, '', 240),
			albumArtUrl: sanitizeMediaUrl(t.albumArtUrl, ''),
			durationMs: finiteNonNegInt(t.durationMs, 0),
			progressMs: finiteNonNegInt(t.progressMs, 0),
			isPlaying: Boolean(t.isPlaying),
			url: sanitizeMediaUrl(t.url, '')
		};
	}
	return {
		configured: Boolean(raw.configured),
		connected: Boolean(raw.connected),
		enabled: Boolean(raw.enabled),
		status,
		error: nullableStr(raw.error, 512),
		accountName: nullableStr(raw.accountName, 160),
		...(typeof raw.autoPaused === 'boolean' ? { autoPaused: raw.autoPaused } : {}),
		track,
		fetchedAtMs: finiteNonNegInt(raw.fetchedAtMs, 0),
		updatedAtMs: finiteNonNegInt(raw.updatedAtMs, 0),
		...(typeof raw.clientReceivedAtMs === 'number' && Number.isFinite(raw.clientReceivedAtMs)
			? { clientReceivedAtMs: raw.clientReceivedAtMs }
			: {})
	};
}

function normalizeRollEntry(raw: unknown): DiscordRollEntry | null {
	if (!isPlainObj(raw)) return null;
	if (typeof raw.value !== 'number' || !Number.isFinite(raw.value)) return null;
	const assignedSlot: PlayerSlot | null =
		raw.assignedSlot === 'p1' || raw.assignedSlot === 'p2' ? raw.assignedSlot : null;
	return {
		messageId: clipStr(raw.messageId, '', 64),
		userId: clipStr(raw.userId, '', 64),
		username: clipStr(raw.username, '', 128),
		displayName: clipStr(raw.displayName, '', 128),
		value: raw.value,
		timestampMs: finiteNonNegInt(raw.timestampMs, 0),
		assignedSlot,
		...(raw.assignedPlayerName === null || typeof raw.assignedPlayerName === 'string'
			? { assignedPlayerName: nullableStr(raw.assignedPlayerName, 160) }
			: {})
	};
}

function normalizeDiscordRolls(raw: unknown): DiscordRollsLive | null {
	if (!isPlainObj(raw)) return null;
	const status =
		typeof raw.status === 'string' &&
		VALID_ROLLS_STATUSES.has(raw.status as DiscordRollsLive['status'])
			? (raw.status as DiscordRollsLive['status'])
			: 'disabled';
	const unmatched: DiscordRollEntry[] = [];
	if (Array.isArray(raw.unmatched)) {
		for (let i = 0; i < raw.unmatched.length && unmatched.length < 64; i++) {
			const entry = normalizeRollEntry(raw.unmatched[i]);
			if (entry) unmatched.push(entry);
		}
	}
	return {
		enabled: Boolean(raw.enabled),
		configured: Boolean(raw.configured),
		status,
		error: nullableStr(raw.error, 512),
		channelId: nullableStr(raw.channelId, 64),
		p1Roll: normalizeRollEntry(raw.p1Roll),
		p2Roll: normalizeRollEntry(raw.p2Roll),
		unmatched,
		...(typeof raw.missingContentIntent === 'boolean'
			? { missingContentIntent: raw.missingContentIntent }
			: {}),
		updatedAtMs: finiteNonNegInt(raw.updatedAtMs, 0)
	};
}

function loadPersistedState(): OverlayState {
	if (!browser) return createDefaultState();
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (raw) {
			const parsed = JSON.parse(raw) as Partial<OverlayState>;
			if (parsed && parsed.version === 1 && Array.isArray(parsed.maps) && parsed.p1 && parsed.p2) {
				return stripSecrets(normalizeState(parsed));
			}
		}
	} catch {
		// Fall back cleanly to default state
	}
	return createDefaultState();
}

export function createOverlaySync(role: 'overlay' | 'control') {
	let state = $state<OverlayState>(
		role === 'control' ? loadPersistedState() : createDefaultState()
	);
	let castersLive = $state<DiscordCastersLive>(createEmptyCastersLive());
	let spotifyLive = $state<SpotifyNowPlayingLive>(createEmptySpotifyLive());
	let discordRolls = $state<DiscordRollsLive>(createEmptyDiscordRolls());
	let lastSpotifyFetchedAt = 0;
	let connected = $state(false);
	let synced = $state(false);
	let socket: WebSocket | null = null;
	let channel: BroadcastChannel | null = null;
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let reconnectAttempts = 0;
	let persistTimer: ReturnType<typeof setTimeout> | null = null;
	let pendingPersist: OverlayState | null = null;
	let dirtyWhileDisconnected = false;
	let wsSyncedOnce = false;
	let lastLocalSendMs = 0;
	let disposed = false;
	let syncWaiters: Array<() => void> = [];

	function resolveSyncWaiters() {
		if (syncWaiters.length === 0) return;
		const waiters = syncWaiters;
		syncWaiters = [];
		for (const fn of waiters) fn();
	}

	function whenSynced(timeoutMs = 2500): Promise<void> {
		if (synced) return Promise.resolve();
		return new Promise((resolve) => {
			let settled = false;
			const finish = () => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				const idx = syncWaiters.indexOf(finish);
				if (idx >= 0) syncWaiters.splice(idx, 1);
				resolve();
			};
			const timer = setTimeout(finish, timeoutMs);
			syncWaiters.push(finish);
		});
	}

	function safeSocketSend(payload: unknown): boolean {
		if (!socket || socket.readyState !== WebSocket.OPEN) return false;
		try {
			socket.send(JSON.stringify(payload));
			return true;
		} catch {
			return false;
		}
	}

	function deepEqual(a: unknown, b: unknown): boolean {
		if (Object.is(a, b)) return true;
		if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
		if (Array.isArray(a) || Array.isArray(b)) {
			if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
			for (let i = 0; i < a.length; i++) {
				if (!deepEqual(a[i], b[i])) return false;
			}
			return true;
		}
		const ka = Object.keys(a as Record<string, unknown>);
		const kb = Object.keys(b as Record<string, unknown>);
		if (ka.length !== kb.length) return false;
		for (let i = 0; i < ka.length; i++) {
			const k = ka[i];
			if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
			if (!deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
		}
		return true;
	}

	function patchStateSlices(next: OverlayState): boolean {
		let changed = false;
		const keys = Object.keys(next) as Array<keyof OverlayState>;
		for (let i = 0; i < keys.length; i++) {
			const k = keys[i];
			const cur = untrack(() => (state as unknown as Record<string, unknown>)[k]);
			if (!deepEqual(cur, next[k])) {
				(state as unknown as Record<string, unknown>)[k] = next[k];
				changed = true;
			}
		}
		return changed;
	}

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

	function applyIncoming(next: OverlayState, fromSocket = true) {
		if (!next || next.version !== 1 || !next.p1 || !next.p2 || !Array.isArray(next.maps)) {
			return;
		}
		const normalized = role === 'overlay' ? stripSecrets(normalizeState(next)) : normalizeState(next);
		if (role === 'control') {
			const curBk = untrack(() => state.beatkhana);
			const tokenCleared = next.beatkhana?.hasAuthToken === false;
			const refreshCleared = next.beatkhana?.hasRefreshToken === false;
			const secretCleared = next.beatkhana?.hasClientSecret === false;
			// Preserve control-desk secrets that are intentionally stripped from wire broadcasts
			normalized.beatkhana = {
				...normalized.beatkhana,
				authToken: tokenCleared
					? ''
					: normalized.beatkhana.authToken || curBk.authToken,
				refreshToken: tokenCleared || refreshCleared
					? ''
					: normalized.beatkhana.refreshToken || curBk.refreshToken,
				oauthClientSecret: secretCleared
					? ''
					: normalized.beatkhana.oauthClientSecret || curBk.oauthClientSecret,
				hasAuthToken: tokenCleared
					? false
					: Boolean(normalized.beatkhana.authToken || curBk.authToken) ||
						normalized.beatkhana.hasAuthToken === true,
				hasRefreshToken: tokenCleared || refreshCleared
					? false
					: Boolean(normalized.beatkhana.refreshToken || curBk.refreshToken) ||
						normalized.beatkhana.hasRefreshToken === true,
				hasClientSecret: secretCleared
					? false
					: Boolean(normalized.beatkhana.oauthClientSecret || curBk.oauthClientSecret) ||
						normalized.beatkhana.hasClientSecret === true
			};
		}
		patchStateSlices(normalized);
		if (role === 'control') {
			persistState(stripSecrets(normalized));
		}
		void fromSocket;
	}

	function broadcastState(next: OverlayState) {
		const wireState = stripSecrets(next);
		persistState(wireState);
		if (safeSocketSend({ type: 'set_state', state: wireState })) {
			dirtyWhileDisconnected = false;
			if (role === 'control') lastLocalSendMs = Date.now();
		} else {
			// Only mark dirty if this tab has already synced from the authoritative WS server;
			// prevents a fresh tab during a server restart from clobbering live state on reconnect.
			if (role === 'control' && wsSyncedOnce) {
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
		if (!msg || typeof msg !== 'object') return;
		if (msg.type === 'telemetry') {
			if (typeof msg.seq === 'number' && msg.seq !== state.sceneSeq) return;
			if (typeof msg.mapId === 'string' && msg.mapId && state.activeMapId && msg.mapId !== state.activeMapId) {
				return;
			}
			if (isPlainObj(msg.p1)) {
				state.gameplay.p1Telemetry = normalizeTelemetry(msg.p1, state.gameplay.p1Telemetry);
			}
			if (isPlainObj(msg.p2)) {
				state.gameplay.p2Telemetry = normalizeTelemetry(msg.p2, state.gameplay.p2Telemetry);
			}
		} else if (msg.type === 'state' && msg.state) {
			if (fromSocket && role === 'control' && dirtyWhileDisconnected) {
				// Local operator edits were made during a WS drop after initial sync; push authoritative state instead of reverting
				dirtyWhileDisconnected = false;
				broadcastState($state.snapshot(state));
				wsSyncedOnce = true;
				synced = true;
				resolveSyncWaiters();
				return;
			}
			if (fromSocket && role === 'control' && wsSyncedOnce && Date.now() - lastLocalSendMs < 1500) {
				const curSceneSeq = untrack(() => state.sceneSeq);
				const curDraftSeq = untrack(() => state.lastDraftEvent?.seq ?? 0);
				const curSideSeq = untrack(() => state.lastSideSelectEvent?.seq ?? 0);
				const curReplaySeq = untrack(() => state.lastReplayCallEvent?.seq ?? 0);
				const incomingStale =
					(typeof msg.state.sceneSeq === 'number' && msg.state.sceneSeq < curSceneSeq) ||
					(isPlainObj(msg.state.lastDraftEvent) &&
						typeof msg.state.lastDraftEvent.seq === 'number' &&
						msg.state.lastDraftEvent.seq < curDraftSeq) ||
					(isPlainObj(msg.state.lastSideSelectEvent) &&
						typeof msg.state.lastSideSelectEvent.seq === 'number' &&
						msg.state.lastSideSelectEvent.seq < curSideSeq) ||
					(isPlainObj(msg.state.lastReplayCallEvent) &&
						typeof msg.state.lastReplayCallEvent.seq === 'number' &&
						msg.state.lastReplayCallEvent.seq < curReplaySeq);
				if (incomingStale) return;
			}
			applyIncoming(msg.state, fromSocket);
			if (fromSocket) {
				wsSyncedOnce = true;
				synced = true;
				resolveSyncWaiters();
			} else if (role === 'control' && !connected && wsSyncedOnce) {
				dirtyWhileDisconnected = true;
			}
		} else if (msg.type === 'casters_live' && msg.live) {
			const clean = normalizeCastersLive(msg.live);
			if (clean) castersLive = clean;
		} else if (msg.type === 'spotify_live' && msg.live) {
			const clean = normalizeSpotifyLive(msg.live);
			if (clean) applySpotifyLive(clean);
		} else if (msg.type === 'discord_rolls' && msg.rolls) {
			const clean = normalizeDiscordRolls(msg.rolls);
			if (clean) discordRolls = clean;
		} else if (fromSocket && msg.type === 'request_init') {
			// Only the operator control desk seeds authoritative server state so OBS /overlay never clobbers saved match data
			if (role === 'control') {
				dirtyWhileDisconnected = false;
				const initial = stripSecrets($state.snapshot(state));
				safeSocketSend({ type: 'init_state', state: initial });
				wsSyncedOnce = true;
				synced = true;
				resolveSyncWaiters();
			}
		}
	}

	function detachSocket(target: WebSocket | null) {
		if (!target) return;
		target.onopen = null;
		target.onmessage = null;
		target.onclose = null;
		target.onerror = null;
		try {
			if (target.readyState === WebSocket.CONNECTING || target.readyState === WebSocket.OPEN) {
				target.close();
			}
		} catch {
			// Ignore close errors
		}
	}

	function connect() {
		if (!browser || disposed) return;

		if (reconnectTimer) {
			clearTimeout(reconnectTimer);
			reconnectTimer = null;
		}

		if (socket) {
			detachSocket(socket);
			socket = null;
			connected = false;
		}

		if (!channel && typeof BroadcastChannel !== 'undefined') {
			channel = new BroadcastChannel(CHANNEL_NAME);
			channel.onmessage = (ev) => handleIncomingMessage(ev.data, false);
		}

		const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
		const wsPath = role === 'control' ? '/control/ws' : '/ws';
		const wsUrl = `${protocol}//${window.location.host}${wsPath}`;

		let nextSocket: WebSocket;
		try {
			nextSocket = new WebSocket(wsUrl);
		} catch {
			if (role === 'control') {
				synced = true;
				resolveSyncWaiters();
			}
			scheduleReconnect();
			return;
		}
		socket = nextSocket;

		nextSocket.onopen = () => {
			if (socket !== nextSocket) return;
			reconnectAttempts = 0;
			connected = true;
		};

		nextSocket.onmessage = (event) => {
			if (socket !== nextSocket) return;
			try {
				handleIncomingMessage(JSON.parse(event.data), true);
			} catch {
				// Ignore malformed payloads
			}
		};

		nextSocket.onclose = () => {
			if (socket !== nextSocket) return;
			connected = false;
			if (role === 'control') {
				synced = true;
				resolveSyncWaiters();
			}
			socket = null;
			scheduleReconnect();
		};

		nextSocket.onerror = () => {
			if (socket !== nextSocket) return;
			connected = false;
			if (role === 'control') {
				synced = true;
				resolveSyncWaiters();
			}
		};
	}

	function scheduleReconnect() {
		if (disposed || reconnectTimer) return;
		const baseDelay = Math.min(15_000, 1000 * Math.pow(2, Math.min(reconnectAttempts, 4)));
		const jitter = Math.floor(Math.random() * 400);
		reconnectAttempts += 1;
		const delay = Math.min(15_000, baseDelay + jitter);
		reconnectTimer = setTimeout(() => {
			reconnectTimer = null;
			connect();
		}, delay);
	}

	function update(mutator: (draft: OverlayState) => void) {
		// $state.snapshot(state) already returns a fresh detached deep clone — no second clone needed
		const prevBk = role === 'control' ? untrack(() => state.beatkhana) : null;
		const clone = $state.snapshot(state) as OverlayState;
		mutator(clone);
		if (prevBk) {
			if (prevBk.authToken && !clone.beatkhana.authToken) {
				clone.beatkhana.hasAuthToken = false;
			}
			if (prevBk.refreshToken && !clone.beatkhana.refreshToken) {
				clone.beatkhana.hasRefreshToken = false;
			}
			if (prevBk.oauthClientSecret && !clone.beatkhana.oauthClientSecret) {
				clone.beatkhana.hasClientSecret = false;
			}
		}
		if (!patchStateSlices(clone)) return;
		broadcastState(clone);
	}

	function updateTelemetry(
		p1?: OverlayState['gameplay']['p1Telemetry'],
		p2?: OverlayState['gameplay']['p2Telemetry']
	) {
		const cleanP1 = p1 ? normalizeTelemetry(p1, state.gameplay.p1Telemetry) : undefined;
		const cleanP2 = p2 ? normalizeTelemetry(p2, state.gameplay.p2Telemetry) : undefined;
		if (cleanP1) state.gameplay.p1Telemetry = cleanP1;
		if (cleanP2) state.gameplay.p2Telemetry = cleanP2;
		const payload = {
			type: 'set_telemetry',
			seq: state.sceneSeq,
			mapId: state.activeMapId ?? null,
			p1: cleanP1 ?? null,
			p2: cleanP2 ?? null
		};
		if (!safeSocketSend(payload) && channel) {
			try {
				channel.postMessage({
					type: 'telemetry',
					seq: state.sceneSeq,
					mapId: state.activeMapId ?? null,
					p1: cleanP1 ?? null,
					p2: cleanP2 ?? null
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
		const clean = normalizeCastersLive(live) ?? createEmptyCastersLive();
		castersLive = clean;
		if (!safeSocketSend({ type: 'set_casters_live', live: clean }) && channel) {
			try {
				channel.postMessage({ type: 'casters_live', live: clean });
			} catch {
				// Ignore channel errors
			}
		}
	}

	function destroy() {
		disposed = true;
		resolveSyncWaiters();
		if (reconnectTimer) {
			clearTimeout(reconnectTimer);
			reconnectTimer = null;
		}
		if (persistTimer) {
			clearTimeout(persistTimer);
			persistTimer = null;
		}
		flushPersist();
		detachSocket(socket);
		socket = null;
		if (channel) {
			channel.onmessage = null;
			try {
				channel.close();
			} catch {
				// Ignore close errors
			}
			channel = null;
		}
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
		whenSynced,
		update,
		updateTelemetry,
		setScene,
		resetAll,
		publishCastersLive,
		setSpotifyLive(live: SpotifyNowPlayingLive) {
			const clean = normalizeSpotifyLive(live);
			if (clean) applySpotifyLive(clean);
		},
		setDiscordRolls(next: DiscordRollsLive) {
			const clean = normalizeDiscordRolls(next);
			if (clean) discordRolls = clean;
		},
		destroy
	};
}
