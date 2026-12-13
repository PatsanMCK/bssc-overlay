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
const HEARTBEAT_INTERVAL_MS = 30_000;
const STATE_SNAPSHOT_FILE = 'overlay.state.json';

/** @param {unknown} v */
const isPlainObject = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));

/** @param {unknown} rawState */
export function sanitizeIncomingState(rawState) {
	if (!isPlainObject(rawState)) return null;
	return stripBeatKhanaSecrets(rawState);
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
function isAllowedControlUpgrade(request) {
	return isAllowedSameOriginHeaders({
		origin: request.headers.origin,
		secFetchSite: request.headers['sec-fetch-site'],
		host: request.headers.host,
		forwardedHost: request.headers['x-forwarded-host'],
		forwardedProto: request.headers['x-forwarded-proto'],
		urlHost: undefined,
		urlProtocol: undefined
	});
}

/**
 * Shared overlay state + WebSocket broadcast hub.
 * @param {import('node:http').Server | import('vite').HttpServer} httpServer
 * @param {string | { overlayPath?: string; controlPath?: string; startPollers?: boolean; persistState?: boolean }} [overlayPathOrOpts='/ws']
 * @param {string} [controlPathArg='/control/ws']
 * @param {{ startPollers?: boolean; persistState?: boolean }} [optsArg]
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

	function scheduleStatePersist() {
		if (!enablePersist || !currentState) return;
		if (persistTimer) clearTimeout(persistTimer);
		persistTimer = setTimeout(() => {
			persistTimer = null;
			if (currentState) writeJsonConfigAtomic(STATE_SNAPSHOT_FILE, currentState).catch(() => {});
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
			if (!isControl && !isOverlay) return;

			if (isControl && !isAllowedControlUpgrade(request)) {
				socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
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
				if (!isControl) return;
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
				} else if (msg.type === 'set_casters_live' && isPlainObject(msg.live)) {
					cachedCastersFrame = JSON.stringify({ type: 'casters_live', live: msg.live });
					broadcastRaw(cachedCastersFrame, ws);
				}
			} catch (err) {
				console.error('[BSSC WS] Invalid message:', err);
			}
		});
	});

	return wss;
}
