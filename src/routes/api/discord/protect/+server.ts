import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { announceDiscordProtect } from '$lib/server/discordAnnouncer.mjs';
import { assertSameOrigin } from '$lib/server/security';

export const POST: RequestHandler = async ({ request, url }) => {
	const originError = assertSameOrigin(request, url);
	if (originError) return originError;

	try {
		const body = await request.json();
		const result = await announceDiscordProtect({
			slot: body?.slot === 'p2' ? 'p2' : 'p1',
			playerName: typeof body?.playerName === 'string' ? body.playerName : '',
			mapName: typeof body?.mapName === 'string' ? body.mapName : '',
			mapCode: typeof body?.mapCode === 'string' ? body.mapCode : ''
		});

		return json(result, { status: result.error ? 502 : 200 });
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Failed to announce protect' },
			{ status: 500 }
		);
	}
};
