import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	assignDiscordRoll,
	clearDiscordRolls,
	getDiscordRollsLive,
	pollDiscordRollsNow
} from '$lib/server/discordRollWatcher.mjs';
import { parseJsonBody } from '$lib/server/security';

export const GET: RequestHandler = async () => {
	return json({ rolls: getDiscordRollsLive() });
};

export const POST: RequestHandler = async ({ request }) => {
	const parsed = await parseJsonBody(request);
	if (!parsed.ok) return parsed.response;
	const body = parsed.body;

	try {
		const action = typeof body.action === 'string' ? body.action : 'poll';

		if (action === 'clear') {
			return json({ ok: true, rolls: clearDiscordRolls() });
		}

		if (action === 'assign') {
			const userId = typeof body.userId === 'string' ? body.userId : '';
			const slot = body.slot === 'p1' || body.slot === 'p2' ? body.slot : null;
			const playerName = typeof body.playerName === 'string' ? body.playerName : null;
			return json({ ok: true, rolls: assignDiscordRoll(userId, slot, playerName) });
		}

		const rolls = await pollDiscordRollsNow();
		return json({ ok: true, rolls });
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Failed to update Discord rolls' },
			{ status: 500 }
		);
	}
};
