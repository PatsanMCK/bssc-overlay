import { json, type Handle } from '@sveltejs/kit';
import {
	assertSameOrigin,
	isPublicOverlayRequest,
	isValidProxySecret
} from '$lib/server/security';

const NO_STORE_API_PREFIXES = ['/api/beatkhana/', '/api/discord/', '/api/spotify/'];

function applySecurityHeaders(response: Response, pathname: string): Response {
	const setHeaders = (headers: Headers) => {
		headers.set('X-Content-Type-Options', 'nosniff');
		headers.set('Referrer-Policy', 'no-referrer');
		if (pathname === '/control' || pathname.startsWith('/control/')) {
			headers.set('X-Frame-Options', 'DENY');
		}
		if (NO_STORE_API_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
			headers.set('Cache-Control', 'no-store');
		}
	};

	try {
		setHeaders(response.headers);
		return response;
	} catch {
		const cloned = new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers: new Headers(response.headers)
		});
		setHeaders(cloned.headers);
		return cloned;
	}
}

export const handle: Handle = async ({ event, resolve }) => {
	const pathname = event.url.pathname;

	if (
		process.env.BSSC_PROXY_SECRET &&
		!isPublicOverlayRequest(pathname, event.request.method) &&
		!isValidProxySecret(event.request.headers)
	) {
		const denied = pathname.startsWith('/api/')
			? json({ error: 'Forbidden' }, { status: 403 })
			: new Response('Forbidden', {
					status: 403,
					headers: { 'Content-Type': 'text/plain; charset=utf-8' }
				});
		return applySecurityHeaders(denied, pathname);
	}

	if (pathname.startsWith('/api/') && pathname !== '/api/spotify/callback') {
		const originError = assertSameOrigin(event.request, event.url);
		if (originError) return applySecurityHeaders(originError, pathname);
	}

	const response = await resolve(event);
	return applySecurityHeaders(response, pathname);
};
