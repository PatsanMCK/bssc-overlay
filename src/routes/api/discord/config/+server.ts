import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	getSanitizedDiscordConfig,
	updateDiscordConfig,
	verifyDiscordChannel
} from '$lib/server/discordAnnouncer.mjs';
import { pollDiscordRollsNow } from '$lib/server/discordRollWatcher.mjs';
import { parseJsonBody } from '$lib/server/security';

export const GET: RequestHandler = async ({ url }) => {
	const { found, config } = await getSanitizedDiscordConfig();
	const shouldVerify = url.searchParams.get('verify') === '1';
	const channelCheck =
		shouldVerify && config.hasToken && config.announceChannelId
			? await verifyDiscordChannel()
			: null;

	return json({ found, config, channelCheck });
};

export const POST: RequestHandler = async ({ request }) => {
	const parsed = await parseJsonBody(request);
	if (!parsed.ok) return parsed.response;
	const body = parsed.body;

	try {
		const action = typeof body.action === 'string' ? body.action : 'save';

		if (action === 'verify') {
			const { found, config } = await getSanitizedDiscordConfig();
			const channelCheck = await verifyDiscordChannel();
			return json({ saved: false, found, config, channelCheck });
		}

		const config = await updateDiscordConfig({
			enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
			botToken: typeof body.botToken === 'string' ? body.botToken : undefined,
			announceChannelId:
				typeof body.announceChannelId === 'string' ? body.announceChannelId : undefined,
			clearToken: Boolean(body.clearToken)
		});

		pollDiscordRollsNow().catch(() => {});

		const channelCheck =
			config.enabled && config.hasToken && config.announceChannelId
				? await verifyDiscordChannel()
				: null;

		return json({ saved: true, config, channelCheck });
	} catch (err) {
		const msg = err instanceof Error ? err.message : '';
		if (msg.includes('snowflake')) {
			return json({ error: msg }, { status: 400 });
		}
		console.error('[BSSC Discord] Failed to update config:', err);
		return json({ error: 'Failed to update discord.config.json' }, { status: 500 });
	}
};
