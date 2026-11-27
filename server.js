import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachOverlayWebSocket } from './src/lib/server/wsBridge.mjs';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
process.env.BSSC_ROOT_DIR ||= ROOT_DIR;
process.chdir(ROOT_DIR);

const { handler } = await import('./build/handler.js');

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';

const server = http.createServer(handler);
attachOverlayWebSocket(server, '/ws');

server.listen(port, host, () => {
	console.log(`[BSSC Overlay] Listening on http://${host}:${port}`);
	console.log(`  Overlay (OBS): http://localhost:${port}/overlay`);
	console.log(`  Control Desk:  http://localhost:${port}/control`);
});
