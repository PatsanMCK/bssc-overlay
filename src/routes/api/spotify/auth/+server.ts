import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { assertSameOrigin } from '$lib/server/security';
import {
	createSpotifyAuthStart,
	exchangeSpotifyManualCode,
	getSanitizedSpotifyConfig,
	suggestSpotifyRedirectUri,
	updateSpotifyConfig
} from '$lib/server/spotifyService.mjs';

export const POST: RequestHandler = async ({ request, url }) => {
	const originError = assertSameOrigin(request, url);
	if (originError) return originError;

	const suggested = suggestSpotifyRedirectUri(request, url);

	try {
		const body = await request.json();
		const action = typeof body?.action === 'string' ? body.action : 'start';

		if (action === 'exchange_code') {
			await exchangeSpotifyManualCode(body?.codeOrUrl, body?.redirectUri);
			return json({
				connected: true,
				...(await getSanitizedSpotifyConfig(suggested))
			});
		}

		if (
			typeof body?.clientId === 'string' ||
			typeof body?.clientSecret === 'string' ||
			typeof body?.redirectUri === 'string'
		) {
			await updateSpotifyConfig({
				enabled: true,
				clientId: typeof body?.clientId === 'string' ? body.clientId : undefined,
				clientSecret: typeof body?.clientSecret === 'string' ? body.clientSecret : undefined,
				redirectUri: typeof body?.redirectUri === 'string' ? body.redirectUri : undefined
			});
		}

		const started = await createSpotifyAuthStart(
			typeof body?.redirectUri === 'string' ? body.redirectUri : ''
		);
		return json(started);
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Failed to start Spotify OAuth' },
			{ status: 400 }
		);
	}
};
