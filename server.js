import http from 'node:http';
import { handler } from './build/handler.js';
import { attachOverlayWebSocket } from './src/lib/server/wsBridge.mjs';

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';

const server = http.createServer(handler);
attachOverlayWebSocket(server, '/ws');

server.listen(port, host, () => {
	console.log(`[BSSC Overlay] Listening on http://${host}:${port}`);
	console.log(`  Overlay (OBS): http://localhost:${port}/overlay`);
	console.log(`  Control Desk:  http://localhost:${port}/control`);
});
