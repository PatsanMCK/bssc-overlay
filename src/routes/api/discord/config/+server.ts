import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	getSanitizedDiscordConfig,
	updateDiscordConfig,
	verifyDiscordChannel
} from '$lib/server/discordAnnouncer.mjs';
import { assertSameOrigin } from '$lib/server/security';

export const GET: RequestHandler = async ({ request, url }) => {
	const originError = assertSameOrigin(request, url);
	if (originError) return originError;

	const { found, config } = await getSanitizedDiscordConfig();
	const shouldVerify = url.searchParams.get('verify') === '1';
	const channelCheck =
		shouldVerify && config.hasToken && config.announceChannelId
			? await verifyDiscordChannel()
			: null;

	return json({
		found,
		config,
		channelCheck
	});
};

export const POST: RequestHandler = async ({ request, url }) => {
	const originError = assertSameOrigin(request, url);
	if (originError) return originError;

	try {
		const body = await request.json();
		const action = typeof body?.action === 'string' ? body.action : 'save';

		if (action === 'verify') {
			const { found, config } = await getSanitizedDiscordConfig();
			const channelCheck = await verifyDiscordChannel();
			return json({ saved: false, found, config, channelCheck });
		}

		const config = await updateDiscordConfig({
			enabled: Boolean(body?.enabled),
			botToken: typeof body?.botToken === 'string' ? body.botToken : '',
			announceChannelId:
				typeof body?.announceChannelId === 'string' ? body.announceChannelId : '',
			clearToken: Boolean(body?.clearToken)
		});

		const channelCheck =
			config.enabled && config.hasToken && config.announceChannelId
				? await verifyDiscordChannel()
				: null;

		return json({
			saved: true,
			config,
			channelCheck
		});
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Failed to update discord.config.json' },
			{ status: 500 }
		);
	}
};
