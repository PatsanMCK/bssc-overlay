import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachOverlayWebSocket } from './src/lib/server/wsBridge.mjs';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
process.env.BSSC_ROOT_DIR ||= ROOT_DIR;
process.chdir(ROOT_DIR);

const { handler } = await import('./build/handler.js');

const rawPort = process.env.PORT ?? '3000';
const port = Number(rawPort);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
	console.error(`[BSSC Overlay] Invalid PORT "${rawPort}" — expected integer 1..65535`);
	process.exit(1);
}
const host = process.env.HOST || '127.0.0.1';

const server = http.createServer(handler);
const wss = attachOverlayWebSocket(server, {
	overlayPath: '/ws',
	controlPath: '/control/ws',
	rejectUnknownUpgrade: true
});

server.on('error', (err) => {
	console.error('[BSSC Overlay] HTTP server error:', err);
	process.exit(1);
});

const shutdown = (signal) => {
	console.log(`[BSSC Overlay] Received ${signal}, shutting down...`);
	try {
		wss.close();
	} catch {}
	server.close(() => process.exit(0));
	setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

server.listen(port, host, () => {
	console.log(`[BSSC Overlay] Listening on http://${host}:${port}`);
	console.log(`  Overlay (OBS): http://localhost:${port}/overlay`);
	console.log(`  Control Desk:  http://localhost:${port}/control`);
});
