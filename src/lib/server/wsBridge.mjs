import { WebSocketServer } from 'ws';
import { getDiscordCastersBridge } from './discordCasters.mjs';

/**
 * Shared in-memory overlay state + WebSocket broadcast hub.
 * Attached to both Vite dev server (vite.config.ts) and production Node server (server.js).
 *
 * - `overlayPath` (`/ws`): read-only stream for OBS `/overlay` clients
 * - `controlPath` (`/control/ws`): read-write channel for authenticated `/control` operators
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

	const wss = new WebSocketServer({ noServer: true });
	const discordBridge = getDiscordCastersBridge();

	discordBridge.initFromDisk().catch((/** @type {unknown} */ err) => {
		console.error('[BSSC Discord] Init failed:', err);
	});

	discordBridge.subscribe((/** @type {any} */ live) => {
		const payload = JSON.stringify({ type: 'casters_live', live });
		for (const client of wss.clients) {
			if (client.readyState === 1) {
				client.send(payload);
			}
		}
	});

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
			ws.send(JSON.stringify({ type: 'casters_live', live: discordBridge.getLiveState() }));

			ws.on('message', (raw) => {
				try {
					const msg = JSON.parse(raw.toString());
					if (msg.type === 'ping') {
						ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
						return;
					}

					// Only authenticated /control/ws clients may mutate or seed overlay state
					if (!isControl) return;

					if (msg.type === 'set_state' && msg.state) {
						currentState = msg.state;
						const payload = JSON.stringify({ type: 'state', state: currentState });
						for (const client of wss.clients) {
							if (client.readyState === 1) {
								client.send(payload);
							}
						}
					} else if (msg.type === 'init_state' && msg.state && !currentState) {
						currentState = msg.state;
						const payload = JSON.stringify({ type: 'state', state: currentState });
						for (const client of wss.clients) {
							if (client.readyState === 1) {
								client.send(payload);
							}
						}
					}
				} catch (err) {
					console.error('[BSSC WS] Invalid message:', err);
				}
			});
		}
	);

	return wss;
}
