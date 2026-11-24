import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, type Plugin } from 'vite';
import { attachOverlayWebSocket } from './src/lib/server/wsBridge.mjs';

function bsscWsPlugin(): Plugin {
	return {
		name: 'bssc-overlay-ws',
		configureServer(server) {
			if (server.httpServer) {
				attachOverlayWebSocket(server.httpServer, '/ws');
			}
		},
		configurePreviewServer(server) {
			if (server.httpServer) {
				attachOverlayWebSocket(server.httpServer, '/ws');
			}
		}
	};
}

export default defineConfig({
	plugins: [sveltekit(), bsscWsPlugin()],
	server: {
		port: 5173
	}
});
