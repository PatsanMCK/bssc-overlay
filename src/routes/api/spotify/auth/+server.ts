import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { parseJsonBody } from '$lib/server/security';
import {
	createSpotifyAuthStart,
	exchangeSpotifyManualCode,
	getSanitizedSpotifyConfig,
	suggestSpotifyRedirectUri,
	updateSpotifyConfig,
	validateSpotifyRedirectUri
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

		// Validate redirectUri BEFORE persisting so invalid URIs are never written to spotify.config.json
		let validatedRedirectUri: string | undefined;
		if (typeof body.redirectUri === 'string' && body.redirectUri.trim()) {
			const check = validateSpotifyRedirectUri(body.redirectUri);
			if (!check.ok) {
				return json({ error: check.error }, { status: 400 });
			}
			validatedRedirectUri = check.uri;
		}

		if (
			typeof body.clientId === 'string' ||
			typeof body.clientSecret === 'string' ||
			validatedRedirectUri !== undefined
		) {
			await updateSpotifyConfig({
				enabled: true,
				clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
				clientSecret: typeof body.clientSecret === 'string' ? body.clientSecret : undefined,
				redirectUri: validatedRedirectUri
			});
		}

		const started = await createSpotifyAuthStart(validatedRedirectUri ?? '');
		return json(started);
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Failed to start Spotify OAuth' },
			{ status: 400 }
		);
	}
};
