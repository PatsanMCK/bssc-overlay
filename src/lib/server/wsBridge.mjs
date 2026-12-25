import fs from 'node:fs';
import { WebSocketServer } from 'ws';
import { stripBeatKhanaSecrets } from '../shared/runtimeHelpers.mjs';
import { handleOverlayStateForDiscordAnnouncer } from './discordAnnouncer.mjs';
import {
	getDiscordRollsLive,
	handleOverlayStateForDiscordRolls,
	startDiscordRollWatcher,
	stopDiscordRollWatcher
} from './discordRollWatcher.mjs';
import {
	isAllowedSameOriginHeaders,
	isValidProxySecret,
	resolveProjectPath,
	writeJsonConfigAtomic
} from './jsonConfigStore.mjs';
import {
	getSpotifyLive,
	handleOverlayStateForSpotify,
	startSpotifyPoller,
	stopSpotifyPoller
} from './spotifyService.mjs';

const ATTACHED_SERVERS = new WeakMap();
const TELEMETRY_BACKPRESSURE_BYTES = 256 * 1024;
const MAX_CLIENT_BUFFERED_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_CONNECTIONS = 100;
const HEARTBEAT_INTERVAL_MS = 30_000;
const STATE_SNAPSHOT_FILE = 'overlay.state.json';
const MAX_STATE_DEPTH = 12;
const MAX_STATE_ARRAY_ITEMS = 500;
const MAX_CASTERS_MEMBERS = 64;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** @param {unknown} v */
const isPlainObject = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));

/**
 * Recursively strip prototype-pollution keys and cap depth/array size.
 * @param {unknown} val
 * @param {number} [depth]
 * @returns {unknown}
 */
function stripDangerousKeys(val, depth = 0) {
	if (depth > MAX_STATE_DEPTH) return undefined;
	if (val === null || typeof val !== 'object') return val;
	if (Array.isArray(val)) {
		const len = Math.min(val.length, MAX_STATE_ARRAY_ITEMS);
		const out = [];
		for (let i = 0; i < len; i++) {
			const clean = stripDangerousKeys(val[i], depth + 1);
			if (clean !== undefined) out.push(clean);
		}
		return out;
	}
	const src = /** @type {Record<string, unknown>} */ (val);
	/** @type {Record<string, unknown>} */
	const out = {};
	for (const key of Object.keys(src)) {
		if (DANGEROUS_KEYS.has(key)) continue;
		const clean = stripDangerousKeys(src[key], depth + 1);
		if (clean !== undefined) out[key] = clean;
	}
	return out;
}

/** @param {unknown} rawState */
export function sanitizeIncomingState(rawState) {
	if (!isPlainObject(rawState)) return null;
	const src = /** @type {Record<string, unknown>} */ (rawState);
	if (
		src.version !== 1 ||
		!isPlainObject(src.p1) ||
		!isPlainObject(src.p2) ||
		typeof src.scene !== 'string' ||
		!src.scene.trim() ||
		(src.maps !== undefined && !Array.isArray(src.maps))
	) {
		return null;
	}
	const cleaned = stripDangerousKeys(src);
	if (!isPlainObject(cleaned)) return null;
	return stripBeatKhanaSecrets(cleaned);
}

/**
 * @param {unknown} raw
 * @param {number} [maxLen]
 */
function safeShortString(raw, maxLen = 256) {
	if (typeof raw !== 'string') return '';
	const s = raw.trim();
	return s.length > maxLen ? s.slice(0, maxLen) : s;
}

/**
 * @param {unknown} raw
 * @param {number} [maxLen]
 */
function safeNullableString(raw, maxLen = 256) {
	if (raw === null || raw === undefined) return null;
	const s = safeShortString(String(raw), maxLen);
	return s || null;
}

/** @param {unknown} raw */
function sanitizeCastersLive(raw) {
	if (!isPlainObject(raw)) return null;
	const src = /** @type {Record<string, unknown>} */ (raw);
	const rawMembers = Array.isArray(src.members) ? src.members : [];
	const members = [];
	const limit = Math.min(rawMembers.length, MAX_CASTERS_MEMBERS);
	for (let i = 0; i < limit; i++) {
		const m = rawMembers[i];
		if (!isPlainObject(m)) continue;
		const rec = /** @type {Record<string, unknown>} */ (m);
		const id = safeShortString(rec.id, 128);
		if (!id) continue;
		members.push({
			id,
			username: safeShortString(rec.username, 128),
			displayName: safeShortString(rec.displayName, 128),
			avatarUrl: safeShortString(rec.avatarUrl, 2048),
			selfMute: Boolean(rec.selfMute),
			selfDeaf: Boolean(rec.selfDeaf),
			serverMute: Boolean(rec.serverMute),
			serverDeaf: Boolean(rec.serverDeaf),
			speaking: Boolean(rec.speaking),
			inChannel: rec.inChannel !== false
		});
	}
	const updatedAtMs =
		typeof src.updatedAtMs === 'number' && Number.isFinite(src.updatedAtMs) && src.updatedAtMs >= 0
			? src.updatedAtMs
			: Date.now();
	return {
		configured: Boolean(src.configured),
		enabled: Boolean(src.enabled),
		joinVoice: Boolean(src.joinVoice),
		status: safeShortString(src.status, 32) || 'disabled',
		error: safeNullableString(src.error, 256),
		botTag: safeNullableString(src.botTag, 128),
		guildId: safeNullableString(src.guildId, 64),
		guildName: safeNullableString(src.guildName, 128),
		channelId: safeNullableString(src.channelId, 64),
		channelName: safeNullableString(src.channelName, 128),
		members,
		updatedAtMs
	};
}

const TEL_NUM_KEYS = [
	'accuracy',
	'score',
	'combo',
	'notesMissed',
	'badCuts',
	'wallHits',
	'bombHits',
	'songPosition',
	'scoreWithModifiers',
	'maxScore',
	'maxScoreWithModifiers',
	'maxCombo',
	'playerHealth'
];

/** @param {unknown} raw */
function sanitizeTelemetry(raw) {
	if (!isPlainObject(raw)) return null;
	const src = /** @type {Record<string, unknown>} */ (raw);
	/** @type {Record<string, number>} */
	const out = {};
	let hasAny = false;
	for (let i = 0; i < TEL_NUM_KEYS.length; i++) {
		const k = TEL_NUM_KEYS[i];
		const v = src[k];
		if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
			out[k] = k === 'accuracy' ? Math.min(100, v) : k === 'playerHealth' ? Math.min(1, v) : v;
			hasAny = true;
		}
	}
	return hasAny ? out : null;
}

function loadPersistedServerState() {
	try {
		const raw = fs.readFileSync(resolveProjectPath(STATE_SNAPSHOT_FILE), 'utf8');
		const parsed = JSON.parse(raw);
		if (isPlainObject(parsed) && parsed.version === 1 && isPlainObject(parsed.p1) && isPlainObject(parsed.p2)) {
			return sanitizeIncomingState(parsed);
		}
	} catch {
		// No persisted state yet
	}
	return null;
}

/** @param {import('node:http').IncomingMessage} request */
function isAllowedWsUpgrade(request) {
	const encrypted = Boolean(/** @type {any} */ (request.socket)?.encrypted);
	return isAllowedSameOriginHeaders({
		origin: request.headers.origin,
		secFetchSite: request.headers['sec-fetch-site'],
		host: request.headers.host,
		forwardedHost: request.headers['x-forwarded-host'],
		forwardedProto: request.headers['x-forwarded-proto'],
		urlHost: undefined,
		urlProtocol: encrypted ? 'https:' : 'http:'
	});
}

/**
 * Shared overlay state + WebSocket broadcast hub.
 * @param {import('node:http').Server | import('vite').HttpServer} httpServer
 * @param {string | { overlayPath?: string; controlPath?: string; startPollers?: boolean; persistState?: boolean; rejectUnknownUpgrade?: boolean; maxConnections?: number }} [overlayPathOrOpts='/ws']
 * @param {string} [controlPathArg='/control/ws']
 * @param {{ startPollers?: boolean; persistState?: boolean; rejectUnknownUpgrade?: boolean; maxConnections?: number }} [optsArg]
 */
export function attachOverlayWebSocket(
	httpServer,
	overlayPathOrOpts = '/ws',
	controlPathArg = '/control/ws',
	optsArg = {}
) {
	if (ATTACHED_SERVERS.has(httpServer)) return ATTACHED_SERVERS.get(httpServer);

	const isOptsObj = typeof overlayPathOrOpts === 'object' && overlayPathOrOpts !== null;
	const overlayPath = isOptsObj ? (overlayPathOrOpts.overlayPath ?? '/ws') : overlayPathOrOpts;
	const controlPath = isOptsObj ? (overlayPathOrOpts.controlPath ?? '/control/ws') : controlPathArg;
	const opts = isOptsObj ? overlayPathOrOpts : optsArg;

	const enablePollers = opts.startPollers !== false;
	const enablePersist = opts.persistState !== false && enablePollers;
	const rejectUnknownUpgrade = Boolean(opts.rejectUnknownUpgrade);
	const maxConnections =
		typeof opts.maxConnections === 'number' && Number.isInteger(opts.maxConnections) && opts.maxConnections > 0
			? opts.maxConnections
			: DEFAULT_MAX_CONNECTIONS;

	/** @type {Record<string, unknown> | null} */
	let currentState = enablePersist ? loadPersistedServerState() : null;
	/** @type {string | null} */
	let cachedStateFrame = currentState ? JSON.stringify({ type: 'state', state: currentState }) : null;
	/** @type {string | null} */
	let cachedCastersFrame = null;
	/** @type {string | null} */
	let cachedSpotifyFrame = null;
	/** @type {string | null} */
	let cachedRollsFrame = null;
	/** @type {ReturnType<typeof setTimeout> | null} */
	let persistTimer = null;
	let persistDirty = false;
	let persistInFlight = false;

	function scheduleStatePersist() {
		if (!enablePersist || !currentState) return;
		persistDirty = true;
		if (persistTimer) clearTimeout(persistTimer);
		persistTimer = setTimeout(() => {
			persistTimer = null;
			const snap = currentState;
			if (!snap) return;
			persistInFlight = true;
			writeJsonConfigAtomic(STATE_SNAPSHOT_FILE, snap)
				.then(() => {
					if (currentState === snap) persistDirty = false;
				})
				.catch(() => {})
				.finally(() => {
					persistInFlight = false;
				});
		}, 400);
		persistTimer.unref?.();
	}

	if (enablePollers) {
		const initialSpotify = getSpotifyLive();
		if (initialSpotify) cachedSpotifyFrame = JSON.stringify({ type: 'spotify_live', live: initialSpotify });
		const initialRolls = getDiscordRollsLive();
		if (initialRolls) cachedRollsFrame = JSON.stringify({ type: 'discord_rolls', rolls: initialRolls });
	}

	const REQUEST_INIT_FRAME = '{"type":"request_init"}';
	const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
	ATTACHED_SERVERS.set(httpServer, wss);

	function getStateFrame() {
		if (!currentState) return null;
		if (!cachedStateFrame) cachedStateFrame = JSON.stringify({ type: 'state', state: currentState });
		return cachedStateFrame;
	}

	/**
	 * @param {string | null} payload
	 * @param {import('ws').WebSocket | null} [except]
	 * @param {boolean} [droppable]
	 */
	function broadcastRaw(payload, except = null, droppable = false) {
		if (!payload) return;
		for (const client of wss.clients) {
			if (client === except || client.readyState !== 1) continue;
			if (client.bufferedAmount > MAX_CLIENT_BUFFERED_BYTES) {
				try {
					client.terminate();
				} catch {}
				continue;
			}
			if (droppable && client.bufferedAmount > TELEMETRY_BACKPRESSURE_BYTES) continue;
			try {
				client.send(payload);
			} catch {
				// Ignore closing socket errors
			}
		}
	}

	const heartbeatTimer = setInterval(() => {
		for (const client of wss.clients) {
			if (/** @type {any} */ (client).__bsscAlive === false) {
				client.terminate();
				continue;
			}
			/** @type {any} */ (client).__bsscAlive = false;
			try {
				client.ping();
			} catch {}
		}
	}, HEARTBEAT_INTERVAL_MS);
	heartbeatTimer.unref?.();

	function flushStatePersistSync() {
		if (!enablePersist || !currentState) return;
		try {
			const cfgPath = resolveProjectPath(STATE_SNAPSHOT_FILE);
			const tmpPath = `${cfgPath}.${process.pid}.shutdown.tmp`;
			fs.writeFileSync(tmpPath, JSON.stringify(currentState, null, 2), { encoding: 'utf8', mode: 0o600 });
			fs.renameSync(tmpPath, cfgPath);
		} catch {
			// Best-effort shutdown flush
		}
	}

	wss.on('close', () => {
		clearInterval(heartbeatTimer);
		if (persistTimer) {
			clearTimeout(persistTimer);
			persistTimer = null;
		}
		if (persistDirty || persistInFlight) {
			persistDirty = false;
			flushStatePersistSync();
		}
		if (enablePollers) {
			stopSpotifyPoller();
			stopDiscordRollWatcher();
		}
	});

	if (enablePollers) {
		/** @type {any} */ (globalThis).__bsscWsHub = {
			/** @param {any} live */
			broadcastSpotifyLive(live) {
				cachedSpotifyFrame = JSON.stringify({ type: 'spotify_live', live });
				broadcastRaw(cachedSpotifyFrame);
			},
			/** @param {any} rolls */
			broadcastDiscordRolls(rolls) {
				cachedRollsFrame = JSON.stringify({ type: 'discord_rolls', rolls });
				broadcastRaw(cachedRollsFrame);
			}
		};
		startSpotifyPoller();
		startDiscordRollWatcher(() => currentState);
	}

	httpServer.on('upgrade', (request, socket, head) => {
		try {
			const rawUrl = request.url || '/';
			const qIdx = rawUrl.indexOf('?');
			const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
			const isControl = pathname === controlPath;
			const isOverlay = pathname === overlayPath;
			if (!isControl && !isOverlay) {
				if (rejectUnknownUpgrade) {
					socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
					socket.destroy();
				}
				return;
			}

			if (!isAllowedWsUpgrade(request)) {
				socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
				socket.destroy();
				return;
			}
			if (isControl && !isValidProxySecret(request.headers)) {
				socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
				socket.destroy();
				return;
			}
			if (wss.clients.size >= maxConnections) {
				socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
				socket.destroy();
				return;
			}
			wss.handleUpgrade(request, socket, head, (ws) => {
				wss.emit('connection', ws, request, isControl);
			});
		} catch {
			socket.destroy();
		}
	});

	wss.on('connection', (ws, _request, isControl = false) => {
		/** @type {any} */ (ws).__bsscAlive = true;
		ws.on('pong', () => {
			/** @type {any} */ (ws).__bsscAlive = true;
		});
		ws.on('error', () => {});

		const stateFrame = getStateFrame();
		if (stateFrame) ws.send(stateFrame);
		else if (isControl) ws.send(REQUEST_INIT_FRAME);
		if (cachedCastersFrame) ws.send(cachedCastersFrame);
		if (cachedSpotifyFrame) ws.send(cachedSpotifyFrame);
		if (cachedRollsFrame) ws.send(cachedRollsFrame);

		ws.on('message', (raw) => {
			try {
				if (!isControl) {
					try {
						ws.close(1008, 'Read-only endpoint');
					} catch {
						ws.terminate();
					}
					return;
				}
				const msg = JSON.parse(raw.toString());
				if (!isPlainObject(msg)) return;

				if (msg.type === 'set_telemetry') {
					if (!currentState) return;
					const curSeq = Number(/** @type {any} */ (currentState).sceneSeq ?? 0);
					if (typeof msg.seq !== 'number' || msg.seq !== curSeq) return;
					const curMapId = /** @type {any} */ (currentState).activeMapId;
					if (typeof msg.mapId === 'string' && msg.mapId && curMapId && msg.mapId !== curMapId) return;

					const p1 = sanitizeTelemetry(msg.p1);
					const p2 = sanitizeTelemetry(msg.p2);
					if (!p1 && !p2) return;
					const gp = /** @type {any} */ (currentState).gameplay;
					if (isPlainObject(gp)) {
						if (p1) gp.p1Telemetry = isPlainObject(gp.p1Telemetry) ? { ...gp.p1Telemetry, ...p1 } : p1;
						if (p2) gp.p2Telemetry = isPlainObject(gp.p2Telemetry) ? { ...gp.p2Telemetry, ...p2 } : p2;
						cachedStateFrame = null;
					}
					let hasReceivers = false;
					for (const client of wss.clients) {
						if (client !== ws && client.readyState === 1) {
							hasReceivers = true;
							break;
						}
					}
					if (hasReceivers) {
						broadcastRaw(
							JSON.stringify({
								type: 'telemetry',
								seq: curSeq,
								mapId: typeof msg.mapId === 'string' ? msg.mapId : curMapId ?? null,
								p1,
								p2
							}),
							ws,
							true
						);
					}
				} else if (msg.type === 'set_state' || msg.type === 'init_state') {
					if (msg.type === 'init_state' && currentState) {
						const authoritative = getStateFrame();
						if (authoritative && ws.readyState === 1) ws.send(authoritative);
						return;
					}
					const safeState = sanitizeIncomingState(msg.state);
					if (!safeState) return;
					const prevState = currentState;
					currentState = safeState;
					cachedStateFrame = JSON.stringify({ type: 'state', state: currentState });
					broadcastRaw(cachedStateFrame, ws);
					scheduleStatePersist();
					if (enablePollers) {
						handleOverlayStateForSpotify(currentState, prevState);
						handleOverlayStateForDiscordRolls(currentState, prevState);
						if (msg.type === 'set_state') {
							handleOverlayStateForDiscordAnnouncer(currentState, prevState);
						}
					}
				} else if (msg.type === 'set_casters_live') {
					const safeLive = sanitizeCastersLive(msg.live);
					if (!safeLive) return;
					cachedCastersFrame = JSON.stringify({ type: 'casters_live', live: safeLive });
					broadcastRaw(cachedCastersFrame, ws);
				}
			} catch (err) {
				console.error('[BSSC WS] Invalid message:', err);
			}
		});
	});

	return wss;
}
