import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { assertSameOrigin } from '$lib/server/security';
import {
	getSanitizedSpotifyConfig,
	pollSpotifyNow,
	suggestSpotifyRedirectUri,
	updateSpotifyConfig
} from '$lib/server/spotifyService.mjs';

export const GET: RequestHandler = async ({ request, url }) => {
	const originError = assertSameOrigin(request, url);
	if (originError) return originError;

	const suggested = suggestSpotifyRedirectUri(request, url);
	return json(await getSanitizedSpotifyConfig(suggested));
};

export const POST: RequestHandler = async ({ request, url }) => {
	const originError = assertSameOrigin(request, url);
	if (originError) return originError;

	const suggested = suggestSpotifyRedirectUri(request, url);

	try {
		const body = await request.json();
		const action = typeof body?.action === 'string' ? body.action : 'save';

		if (action === 'poll') {
			await pollSpotifyNow(true);
			return json({
				ok: true,
				...(await getSanitizedSpotifyConfig(suggested))
			});
		}

		if (action === 'disconnect') {
			await updateSpotifyConfig({ disconnect: true });
			return json({
				saved: true,
				...(await getSanitizedSpotifyConfig(suggested))
			});
		}

		await updateSpotifyConfig({
			enabled: typeof body?.enabled === 'boolean' ? body.enabled : undefined,
			clientId: typeof body?.clientId === 'string' ? body.clientId : undefined,
			clientSecret: typeof body?.clientSecret === 'string' ? body.clientSecret : undefined,
			redirectUri: typeof body?.redirectUri === 'string' ? body.redirectUri : undefined,
			clearSecret: Boolean(body?.clearSecret)
		});

		return json({
			saved: true,
			...(await getSanitizedSpotifyConfig(suggested))
		});
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Failed to update spotify.config.json' },
			{ status: 500 }
		);
	}
};
