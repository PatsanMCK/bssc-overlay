import {
	getWaitingLightshowConfig,
	subscribeWaitingLightshowConfig
} from '$lib/server/waitingLightshowStore';
import type { WaitingLightshowConfig } from '$lib/waiting/types';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ request }) => {
	const encoder = new TextEncoder();
	let cleanup = () => {};

	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			let closed = false;

			const sendConfig = (cfg: WaitingLightshowConfig) => {
				if (closed) return;
				try {
					controller.enqueue(
						encoder.encode(`event: config\ndata: ${JSON.stringify(cfg)}\n\n`)
					);
				} catch {
					cleanup();
				}
			};

			const unsubscribe = subscribeWaitingLightshowConfig(sendConfig);
			const keepalive = setInterval(() => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(': keepalive\n\n'));
				} catch {
					cleanup();
				}
			}, 25_000);

			cleanup = () => {
				if (closed) return;
				closed = true;
				clearInterval(keepalive);
				unsubscribe();
			};

			request.signal.addEventListener('abort', cleanup, { once: true });

			try {
				const initial = await getWaitingLightshowConfig();
				sendConfig(initial);
			} catch {
				cleanup();
				try {
					controller.close();
				} catch {
					// Already closed
				}
			}
		},
		cancel() {
			cleanup();
		}
	});

	return new Response(stream, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache, no-transform',
			Connection: 'keep-alive',
			'X-Accel-Buffering': 'no'
		}
	});
};
