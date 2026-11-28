import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { handleSpotifyOAuthCallback } from '$lib/server/spotifyService.mjs';

export const GET: RequestHandler = async ({ url }) => {
	const code = url.searchParams.get('code') ?? '';
	const state = url.searchParams.get('state') ?? '';
	const error = url.searchParams.get('error') ?? '';

	try {
		await handleSpotifyOAuthCallback({ code, state, error });
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Spotify authorization failed';
		throw redirect(302, `/control?tab=spotify&spotify_error=${encodeURIComponent(message)}`);
	}

	throw redirect(302, '/control?tab=spotify&spotify=connected');
};
