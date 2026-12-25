import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	readBeatKhanaConfig,
	sanitizeBeatKhanaConfigForClient,
	updateBeatKhanaConfig
} from '$lib/server/beatkhanaConfig';
import {
	parseJsonBody,
	validateBeatKhanaApiUrl,
	validateBeatKhanaWsUrl
} from '$lib/server/security';
import type { BeatKhanaRuntimeConfig } from '$lib/types';

export const GET: RequestHandler = async () => {
	const { found, config } = await readBeatKhanaConfig();
	return json({
		found,
		config: found ? sanitizeBeatKhanaConfigForClient(config) : null
	});
};

export const POST: RequestHandler = async ({ request }) => {
	const parsed = await parseJsonBody(request);
	if (!parsed.ok) return parsed.response;
	const body = parsed.body;

	try {
		const cfg = body.config as Partial<BeatKhanaRuntimeConfig> | undefined;
		if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
			return json({ error: 'Invalid config payload' }, { status: 400 });
		}
		if (cfg.apiUrl !== undefined && String(cfg.apiUrl).trim()) {
			const urlCheck = validateBeatKhanaApiUrl(cfg.apiUrl);
			if (!urlCheck.ok) {
				return json({ error: urlCheck.error }, { status: 400 });
			}
			cfg.apiUrl = urlCheck.apiUrl;
		}
		if (cfg.wsUrl !== undefined && String(cfg.wsUrl).trim()) {
			const wsCheck = validateBeatKhanaWsUrl(cfg.wsUrl);
			if (!wsCheck.ok) {
				return json({ error: wsCheck.error }, { status: 400 });
			}
			cfg.wsUrl = wsCheck.wsUrl;
		}

		const saved = await updateBeatKhanaConfig(cfg, {
			clearToken: Boolean(body.clearToken),
			clearClientSecret: Boolean(body.clearClientSecret)
		});

		return json({
			saved: true,
			config: sanitizeBeatKhanaConfigForClient(saved)
		});
	} catch (err: any) {
		if (typeof err?.status === 'number' && err.status === 400 && err instanceof Error) {
			return json({ error: err.message }, { status: 400 });
		}
		console.error('[BSSC BeatKhana] Failed to save config:', err);
		return json({ error: 'Failed to save beatkhana.config.json' }, { status: 500 });
	}
};
