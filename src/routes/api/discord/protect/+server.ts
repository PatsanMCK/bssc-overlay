import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { announceDiscordProtect } from '$lib/server/discordAnnouncer.mjs';
import { parseJsonBody } from '$lib/server/security';

export const POST: RequestHandler = async ({ request }) => {
	const parsed = await parseJsonBody(request);
	if (!parsed.ok) return parsed.response;
	const body = parsed.body;

	try {
		const result = await announceDiscordProtect({
			slot: body.slot === 'p2' ? 'p2' : 'p1',
			playerName: typeof body.playerName === 'string' ? body.playerName : '',
			mapName: typeof body.mapName === 'string' ? body.mapName : '',
			mapCode: typeof body.mapCode === 'string' ? body.mapCode : ''
		});

		return json(result, { status: result.error ? 502 : 200 });
	} catch (err) {
		console.error('[BSSC Discord] Failed to announce protect:', err);
		return json({ error: 'Failed to announce protect' }, { status: 500 });
	}
};
