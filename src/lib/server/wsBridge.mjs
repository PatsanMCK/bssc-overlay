import { WebSocketServer } from 'ws';
import {
	getDiscordRollsLive,
	handleOverlayStateForDiscordRolls,
	startDiscordRollWatcher
} from './discordRollWatcher.mjs';
import { isAllowedSameOriginHeaders } from './jsonConfigStore.mjs';
import {
	getSpotifyLive,
	handleOverlayStateForSpotify,
	startSpotifyPoller
} from './spotifyService.mjs';

const ATTACHED_SERVERS = new WeakMap();
const TELEMETRY_BACKPRESSURE_BYTES = 256 * 1024;
const HEARTBEAT_INTERVAL_MS = 30_000;

/** @param {unknown} v */
function isPlainObject(v) {
	return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

/** @param {unknown} rawState */
function sanitizeIncomingState(rawState) {
	if (!isPlainObject(rawState)) return null;
	const stateObj = /** @type {Record<string, any>} */ (rawState);
	if (!isPlainObject(stateObj.beatkhana)) return stateObj;
	const bk = stateObj.beatkhana;
	if (!bk.authToken && !bk.refreshToken && !bk.oauthClientSecret) return stateObj;
	return {
		...stateObj,
		beatkhana: {
			...bk,
			hasAuthToken: bk.hasAuthToken === false ? false : Boolean(bk.authToken || bk.hasAuthToken),
			hasClientSecret:
				bk.hasClientSecret === false ? false : Boolean(bk.oauthClientSecret || bk.hasClientSecret),
			authToken: '',
			refreshToken: '',
			oauthClientSecret: ''
		}
	};
}

/**
 * Validate Origin / Sec-Fetch-Site on /control/ws upgrades to prevent Cross-Site WebSocket Hijacking.
 * @param {import('node:http').IncomingMessage} request
 */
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
 * Shared in-memory overlay state + WebSocket broadcast hub.
 * Attached to both Vite dev server (vite.config.ts) and production Node server (server.js).
 *
 * - `overlayPath` (`/ws`): read-only stream for OBS `/overlay` clients
 * - `controlPath` (`/control/ws`): read-write channel for `/control` operators
 *
 * @param {import('node:http').Server | import('vite').HttpServer} httpServer
 * @param {string} [overlayPath='/ws']
 * @param {string} [controlPath='/control/ws']
 */
export function attachOverlayWebSocket(
	httpServer,
	overlayPath = '/ws',
	controlPath = '/control/ws'
) {
	if (ATTACHED_SERVERS.has(httpServer)) {
		return ATTACHED_SERVERS.get(httpServer);
	}

	/** @type {Record<string, unknown> | null} */
	let currentState = null;
	/** @type {string | null} */
	let cachedStateFrame = null;
	/** @type {string | null} */
	let cachedCastersFrame = null;
	/** @type {string | null} */
	let cachedSpotifyFrame = null;
	/** @type {string | null} */
	let cachedRollsFrame = null;

	const initialSpotify = getSpotifyLive();
	if (initialSpotify) cachedSpotifyFrame = JSON.stringify({ type: 'spotify_live', live: initialSpotify });
	const initialRolls = getDiscordRollsLive();
	if (initialRolls) cachedRollsFrame = JSON.stringify({ type: 'discord_rolls', rolls: initialRolls });

	const REQUEST_INIT_FRAME = JSON.stringify({ type: 'request_init' });
	const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
	ATTACHED_SERVERS.set(httpServer, wss);

	function getStateFrame() {
		if (!currentState) return null;
		if (!cachedStateFrame) {
			cachedStateFrame = JSON.stringify({ type: 'state', state: currentState });
		}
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
				// Ignore transient send errors on closing sockets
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
			} catch {
				// Ignore
			}
		}
	}, HEARTBEAT_INTERVAL_MS);
	heartbeatTimer.unref?.();

	wss.on('close', () => {
		clearInterval(heartbeatTimer);
	});

	/** @type {any} */ (globalThis).__bsscWsHub = {
		/** @param {Record<string, unknown>} live */
		broadcastSpotifyLive(live) {
			cachedSpotifyFrame = JSON.stringify({ type: 'spotify_live', live });
			broadcastRaw(cachedSpotifyFrame);
		},
		/** @param {Record<string, unknown>} rolls */
		broadcastDiscordRolls(rolls) {
			cachedRollsFrame = JSON.stringify({ type: 'discord_rolls', rolls });
			broadcastRaw(cachedRollsFrame);
		}
	};

	startSpotifyPoller();
	startDiscordRollWatcher(() => currentState);

	httpServer.on(
		'upgrade',
		(
			/** @type {import('node:http').IncomingMessage} */ request,
			/** @type {import('node:stream').Duplex} */ socket,
			/** @type {Buffer} */ head
		) => {
			try {
				const url = new URL(request.url || '/', 'http://localhost');
				const isControl = url.pathname === controlPath;
				const isOverlay = url.pathname === overlayPath;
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
		}
	);

	wss.on(
		'connection',
		(
			/** @type {import('ws').WebSocket} */ ws,
			/** @type {import('node:http').IncomingMessage} */ _request,
			/** @type {boolean} */ isControl = false
		) => {
			/** @type {any} */ (ws).__bsscAlive = true;
			ws.on('pong', () => {
				/** @type {any} */ (ws).__bsscAlive = true;
			});
			ws.on('error', () => {
				// Prevent unhandled socket error from crashing server
			});

			// Immediately send cached authoritative frames (zero JSON.stringify per connect!)
			const stateFrame = getStateFrame();
			if (stateFrame) {
				ws.send(stateFrame);
			} else if (isControl) {
				ws.send(REQUEST_INIT_FRAME);
			}
			if (cachedCastersFrame) ws.send(cachedCastersFrame);
			if (cachedSpotifyFrame) ws.send(cachedSpotifyFrame);
			if (cachedRollsFrame) ws.send(cachedRollsFrame);

			ws.on('message', (raw) => {
				try {
					const msg = JSON.parse(raw.toString());
					if (!isPlainObject(msg)) return;

					// Only /control/ws clients may mutate or seed overlay state
					if (!isControl) return;

					if (msg.type === 'set_telemetry') {
						if (!currentState) return;
						const curSeq = Number(/** @type {any} */ (currentState).sceneSeq ?? 0);
						if (typeof msg.seq !== 'number' || msg.seq !== curSeq) return;
						const curMapId = /** @type {any} */ (currentState).activeMapId;
						if (typeof msg.mapId === 'string' && msg.mapId && curMapId && msg.mapId !== curMapId) {
							return;
						}
						const gp = /** @type {any} */ (currentState).gameplay;
						if (isPlainObject(gp)) {
							if (isPlainObject(msg.p1)) gp.p1Telemetry = msg.p1;
							if (isPlainObject(msg.p2)) gp.p2Telemetry = msg.p2;
							cachedStateFrame = null; // lazily re-serialize only if a client connects
						}
						const payload = JSON.stringify({
							type: 'telemetry',
							seq: curSeq,
							mapId: typeof msg.mapId === 'string' ? msg.mapId : curMapId ?? null,
							p1: isPlainObject(msg.p1) ? msg.p1 : null,
							p2: isPlainObject(msg.p2) ? msg.p2 : null
						});
						broadcastRaw(payload, ws, true);
					} else if (msg.type === 'set_state') {
						const safeState = sanitizeIncomingState(msg.state);
						if (!safeState) return;
						const prevState = currentState;
						currentState = safeState;
						cachedStateFrame = JSON.stringify({ type: 'state', state: currentState });
						broadcastRaw(cachedStateFrame, ws);
						handleOverlayStateForSpotify(currentState, prevState);
						handleOverlayStateForDiscordRolls(currentState, prevState);
					} else if (msg.type === 'init_state') {
						if (currentState) {
							// Another control tab already initialized state — sync this tab to authoritative state
							const authoritative = getStateFrame();
							if (authoritative && ws.readyState === 1) ws.send(authoritative);
							return;
						}
						const safeState = sanitizeIncomingState(msg.state);
						if (!safeState) return;
						currentState = safeState;
						cachedStateFrame = JSON.stringify({ type: 'state', state: currentState });
						broadcastRaw(cachedStateFrame, ws);
						handleOverlayStateForSpotify(currentState, null);
						handleOverlayStateForDiscordRolls(currentState, null);
					} else if (msg.type === 'set_casters_live' && isPlainObject(msg.live)) {
						cachedCastersFrame = JSON.stringify({ type: 'casters_live', live: msg.live });
						broadcastRaw(cachedCastersFrame, ws);
					}
				} catch (err) {
					console.error('[BSSC WS] Invalid message:', err);
				}
			});
		}
	);

	return wss;
}
