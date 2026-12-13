import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { parseJsonBody } from '$lib/server/security';
import {
	createSpotifyAuthStart,
	exchangeSpotifyManualCode,
	getSanitizedSpotifyConfig,
	suggestSpotifyRedirectUri,
	updateSpotifyConfig
} from '$lib/server/spotifyService.mjs';

export const POST: RequestHandler = async ({ request, url }) => {
	const parsed = await parseJsonBody(request);
	if (!parsed.ok) return parsed.response;
	const body = parsed.body;
	const suggested = suggestSpotifyRedirectUri(request, url);

	try {
		const action = typeof body.action === 'string' ? body.action : 'start';

		if (action === 'exchange_code') {
			await exchangeSpotifyManualCode(body.codeOrUrl, body.redirectUri);
			return json({
				connected: true,
				...(await getSanitizedSpotifyConfig(suggested))
			});
		}

		const overrideRedirectUri = typeof body.redirectUri === 'string' ? body.redirectUri.trim() : '';

		if (
			typeof body.clientId === 'string' ||
			typeof body.clientSecret === 'string' ||
			overrideRedirectUri
		) {
			await updateSpotifyConfig({
				enabled: true,
				clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
				clientSecret: typeof body.clientSecret === 'string' ? body.clientSecret : undefined,
				redirectUri: overrideRedirectUri || undefined
			});
		}

		const started = await createSpotifyAuthStart(overrideRedirectUri);
		return json(started);
	} catch (err: any) {
		return json(
			{ error: err instanceof Error ? err.message : 'Failed to start Spotify OAuth' },
			{ status: typeof err?.status === 'number' ? err.status : 400 }
		);
	}
};
