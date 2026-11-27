import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	readBeatKhanaConfig,
	sanitizeBeatKhanaConfigForClient,
	updateBeatKhanaConfig
} from '$lib/server/beatkhanaConfig';
import { assertSameOrigin } from '$lib/server/security';
import type { BeatKhanaRuntimeConfig } from '$lib/types';

export const GET: RequestHandler = async ({ request, url }) => {
	const originError = assertSameOrigin(request, url);
	if (originError) return originError;

	const { found, config } = await readBeatKhanaConfig();
	return json({
		found,
		config: found ? sanitizeBeatKhanaConfigForClient(config) : null
	});
};

export const POST: RequestHandler = async ({ request, url }) => {
	const originError = assertSameOrigin(request, url);
	if (originError) return originError;

	try {
		const body = await request.json();
		const cfg = body?.config as Partial<BeatKhanaRuntimeConfig> | undefined;
		if (!cfg || typeof cfg !== 'object') {
			return json({ error: 'Invalid config payload' }, { status: 400 });
		}

		const saved = await updateBeatKhanaConfig(cfg, {
			clearToken: Boolean(body?.clearToken),
			clearClientSecret: Boolean(body?.clearClientSecret)
		});

		return json({
			saved: true,
			config: sanitizeBeatKhanaConfigForClient(saved)
		});
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Failed to save beatkhana.config.json' },
			{ status: 500 }
		);
	}
};
