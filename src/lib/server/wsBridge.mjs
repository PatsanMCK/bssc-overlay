import { WebSocketServer } from 'ws';
import {
	getDiscordRollsLive,
	handleOverlayStateForDiscordRolls,
	startDiscordRollWatcher
} from './discordRollWatcher.mjs';
import {
	getSpotifyLive,
	handleOverlayStateForSpotify,
	startSpotifyPoller
} from './spotifyService.mjs';

/**
 * Validate Origin / Sec-Fetch-Site on /control/ws upgrades to prevent Cross-Site WebSocket Hijacking.
 * @param {import('node:http').IncomingMessage} request
 */
function isAllowedControlUpgrade(request) {
	const secFetchSite = String(request.headers['sec-fetch-site'] || '').trim().toLowerCase();
	if (secFetchSite === 'cross-site') return false;

	const origin = request.headers.origin;
	if (!origin) return true;

	try {
		const originHost = new URL(origin).host.toLowerCase();
		const allowed = new Set();
		const xfh = String(request.headers['x-forwarded-host'] || '')
			.split(',')[0]
			.trim()
			.toLowerCase();
		const host = String(request.headers.host || '').trim().toLowerCase();
		if (xfh) allowed.add(xfh);
		if (host) allowed.add(host);
		if (process.env.ORIGIN) {
			try {
				allowed.add(new URL(process.env.ORIGIN).host.toLowerCase());
			} catch {
				// Ignore malformed ORIGIN
			}
		}
		return allowed.size === 0 || allowed.has(originHost);
	} catch {
		return false;
	}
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
	/** @type {Record<string, unknown> | null} */
	let currentState = null;
	/** @type {Record<string, unknown> | null} */
	let currentCastersLive = null;
	/** @type {Record<string, unknown> | null} */
	let currentSpotifyLive = getSpotifyLive();
	/** @type {Record<string, unknown> | null} */
	let currentDiscordRolls = getDiscordRollsLive();

	const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

	/**
	 * @param {Record<string, unknown>} message
	 * @param {import('ws').WebSocket | null} [except]
	 */
	function broadcast(message, except = null) {
		let hasRecipient = false;
		for (const client of wss.clients) {
			if (client !== except && client.readyState === 1) {
				hasRecipient = true;
				break;
			}
		}
		if (!hasRecipient) return;
		const payload = JSON.stringify(message);
		for (const client of wss.clients) {
			if (client !== except && client.readyState === 1) {
				client.send(payload);
			}
		}
	}

	/** @type {any} */ (globalThis).__bsscWsHub = {
		/** @param {Record<string, unknown>} live */
		broadcastSpotifyLive(live) {
			currentSpotifyLive = live;
			broadcast({ type: 'spotify_live', live });
		},
		/** @param {Record<string, unknown>} rolls */
		broadcastDiscordRolls(rolls) {
			currentDiscordRolls = rolls;
			broadcast({ type: 'discord_rolls', rolls });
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
			// Immediately send current authoritative state if already initialized
			if (currentState) {
				ws.send(JSON.stringify({ type: 'state', state: currentState }));
			} else if (isControl) {
				ws.send(JSON.stringify({ type: 'request_init' }));
			}
			if (currentCastersLive) {
				ws.send(JSON.stringify({ type: 'casters_live', live: currentCastersLive }));
			}
			if (currentSpotifyLive) {
				ws.send(JSON.stringify({ type: 'spotify_live', live: currentSpotifyLive }));
			}
			if (currentDiscordRolls) {
				ws.send(JSON.stringify({ type: 'discord_rolls', rolls: currentDiscordRolls }));
			}

			ws.on('message', (raw) => {
				try {
					const msg = JSON.parse(raw.toString());

					// Only /control/ws clients may mutate or seed overlay state
					if (!isControl) return;

					if (msg.type === 'set_telemetry') {
						if (!currentState) return;
						const curSeq = Number(/** @type {any} */ (currentState).sceneSeq ?? 0);
						if (typeof msg.seq === 'number' && msg.seq !== curSeq) return;
						const gp = /** @type {any} */ (currentState).gameplay;
						if (gp) {
							if (msg.p1) gp.p1Telemetry = msg.p1;
							if (msg.p2) gp.p2Telemetry = msg.p2;
						}
						broadcast(
							{ type: 'telemetry', seq: curSeq, p1: msg.p1 ?? null, p2: msg.p2 ?? null },
							ws
						);
					} else if (msg.type === 'set_state' && msg.state) {
						const prevState = currentState;
						currentState = msg.state;
						broadcast({ type: 'state', state: currentState }, ws);
						handleOverlayStateForSpotify(currentState, prevState);
						handleOverlayStateForDiscordRolls(currentState, prevState);
					} else if (msg.type === 'init_state' && msg.state && !currentState) {
						currentState = msg.state;
						broadcast({ type: 'state', state: currentState }, ws);
						handleOverlayStateForDiscordRolls(currentState, null);
					} else if (msg.type === 'set_casters_live' && msg.live) {
						currentCastersLive = msg.live;
						broadcast({ type: 'casters_live', live: currentCastersLive }, ws);
					}
				} catch (err) {
					console.error('[BSSC WS] Invalid message:', err);
				}
			});
		}
	);

	return wss;
}
