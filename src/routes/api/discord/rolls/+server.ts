import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	assignDiscordRoll,
	clearDiscordRolls,
	getDiscordRollsLive,
	pollDiscordRollsNow
} from '$lib/server/discordRollWatcher.mjs';
import { isValidDiscordSnowflake } from '$lib/server/jsonConfigStore.mjs';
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
			const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
			if (!isValidDiscordSnowflake(userId)) {
				return json({ error: 'Invalid Discord user ID' }, { status: 400 });
			}
			const slot = body.slot === 'p1' || body.slot === 'p2' ? body.slot : null;
			const rawPlayerName = typeof body.playerName === 'string' ? body.playerName.trim() : '';
			const playerName = rawPlayerName ? rawPlayerName.slice(0, 100) : null;
			return json({ ok: true, rolls: assignDiscordRoll(userId, slot, playerName) });
		}

		const rolls = await pollDiscordRollsNow();
		return json({ ok: true, rolls });
	} catch (err) {
		console.error('[BSSC Discord] Failed to update rolls:', err);
		return json({ error: 'Failed to update Discord rolls' }, { status: 500 });
	}
};
