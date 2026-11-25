import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDiscordCastersBridge } from '$lib/server/discordCasters.mjs';

export const GET: RequestHandler = async () => {
	const bridge = getDiscordCastersBridge();
	await bridge.initFromDisk();
	return json({
		found: bridge.configFound,
		config: bridge.getSanitizedConfig(),
		live: bridge.getLiveState(),
		audioStats: bridge.getAudioStats()
	});
};

export const POST: RequestHandler = async ({ request }) => {
	const bridge = getDiscordCastersBridge();
	await bridge.initFromDisk();

	try {
		const body = await request.json();
		const action = typeof body?.action === 'string' ? body.action : 'save';

		if (action === 'reconnect') {
			await bridge.reconnect();
			return json({
				saved: true,
				config: bridge.getSanitizedConfig(),
				live: bridge.getLiveState()
			});
		}

		if (action === 'disconnect') {
			await bridge.updateConfig({ enabled: false });
			return json({
				saved: true,
				config: bridge.getSanitizedConfig(),
				live: bridge.getLiveState()
			});
		}

		if (action === 'set_voice') {
			await bridge.setJoinVoice(Boolean(body?.joinVoice));
			return json({
				saved: true,
				config: bridge.getSanitizedConfig(),
				live: bridge.getLiveState()
			});
		}

		await bridge.updateConfig({
			enabled: Boolean(body?.enabled),
			joinVoice: body?.joinVoice !== undefined ? Boolean(body.joinVoice) : undefined,
			botToken: typeof body?.botToken === 'string' ? body.botToken : '',
			channelId: typeof body?.channelId === 'string' ? body.channelId : '',
			clearToken: Boolean(body?.clearToken)
		});

		return json({
			saved: true,
			config: bridge.getSanitizedConfig(),
			live: bridge.getLiveState()
		});
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Failed to update discord.config.json' },
			{ status: 500 }
		);
	}
};
