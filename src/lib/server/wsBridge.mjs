import { WebSocketServer } from 'ws';

/**
 * Shared in-memory overlay state + WebSocket broadcast hub.
 * Attached to both Vite dev server (vite.config.ts) and production Node server (server.js).
 *
 * @param {import('node:http').Server | import('vite').HttpServer} httpServer
 * @param {string} [pathName='/ws']
 */
export function attachOverlayWebSocket(httpServer, pathName = '/ws') {
	/** @type {Record<string, unknown> | null} */
	let currentState = null;

	const wss = new WebSocketServer({ noServer: true });

	httpServer.on(
		'upgrade',
		(
			/** @type {import('node:http').IncomingMessage} */ request,
			/** @type {import('node:stream').Duplex} */ socket,
			/** @type {Buffer} */ head
		) => {
			try {
				const url = new URL(request.url || '/', 'http://localhost');
				if (url.pathname !== pathName) return;

				wss.handleUpgrade(request, socket, head, (ws) => {
					wss.emit('connection', ws, request);
				});
			} catch {
				socket.destroy();
			}
		}
	);

	wss.on('connection', (ws) => {
		// Immediately send current authoritative state if already initialized
		if (currentState) {
			ws.send(JSON.stringify({ type: 'state', state: currentState }));
		} else {
			ws.send(JSON.stringify({ type: 'request_init' }));
		}

		ws.on('message', (raw) => {
			try {
				const msg = JSON.parse(raw.toString());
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
				} else if (msg.type === 'ping') {
					ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
				}
			} catch (err) {
				console.error('[BSSC WS] Invalid message:', err);
			}
		});
	});

	return wss;
}
