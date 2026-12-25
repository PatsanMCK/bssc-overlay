import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { parseJsonBody } from '$lib/server/security';
import {
	getSanitizedSpotifyConfig,
	pollSpotifyNow,
	suggestSpotifyRedirectUri,
	updateSpotifyConfig
} from '$lib/server/spotifyService.mjs';

export const GET: RequestHandler = async ({ request, url }) => {
	const suggested = suggestSpotifyRedirectUri(request, url);
	return json(await getSanitizedSpotifyConfig(suggested));
};

export const POST: RequestHandler = async ({ request, url }) => {
	const parsed = await parseJsonBody(request);
	if (!parsed.ok) return parsed.response;
	const body = parsed.body;
	const suggested = suggestSpotifyRedirectUri(request, url);

	try {
		const action = typeof body.action === 'string' ? body.action : 'save';

		if (action === 'poll') {
			await pollSpotifyNow(true);
			return json({ ok: true, ...(await getSanitizedSpotifyConfig(suggested)) });
		}

		if (action === 'disconnect') {
			await updateSpotifyConfig({ disconnect: true });
			return json({ saved: true, ...(await getSanitizedSpotifyConfig(suggested)) });
		}

		await updateSpotifyConfig({
			enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
			clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
			clientSecret: typeof body.clientSecret === 'string' ? body.clientSecret : undefined,
			redirectUri: typeof body.redirectUri === 'string' ? body.redirectUri : undefined,
			clearSecret: Boolean(body.clearSecret)
		});

		return json({ saved: true, ...(await getSanitizedSpotifyConfig(suggested)) });
	} catch (err: any) {
		if (typeof err?.status === 'number' && err.status === 400 && err instanceof Error) {
			return json({ error: err.message }, { status: 400 });
		}
		console.error('[BSSC Spotify] Failed to update config:', err);
		return json({ error: 'Failed to update spotify.config.json' }, { status: 500 });
	}
};
