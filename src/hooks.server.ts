import type { Handle } from '@sveltejs/kit';
import { assertSameOrigin } from '$lib/server/security';

export const handle: Handle = async ({ event, resolve }) => {
	const pathname = event.url.pathname;
	if (pathname.startsWith('/api/') && pathname !== '/api/spotify/callback') {
		const originError = assertSameOrigin(event.request, event.url);
		if (originError) return originError;
	}
	return resolve(event);
};
