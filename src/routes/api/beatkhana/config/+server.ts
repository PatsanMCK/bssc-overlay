import { json } from '@sveltejs/kit';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { RequestHandler } from './$types';
import type { BeatKhanaRuntimeConfig } from '$lib/types';

const CONFIG_PATH = path.resolve(process.cwd(), 'beatkhana.config.json');

export const GET: RequestHandler = async () => {
	try {
		const raw = await fs.readFile(CONFIG_PATH, 'utf8');
		const parsed = JSON.parse(raw) as Partial<BeatKhanaRuntimeConfig>;
		return json({ found: true, config: parsed });
	} catch {
		return json({ found: false, config: null });
	}
};

export const POST: RequestHandler = async ({ request }) => {
	try {
		const body = await request.json();
		const cfg = body?.config as Partial<BeatKhanaRuntimeConfig> | undefined;
		if (!cfg || typeof cfg !== 'object') {
			return json({ error: 'Invalid config payload' }, { status: 400 });
		}

		const sanitized: Partial<BeatKhanaRuntimeConfig> = {
			enabled: Boolean(cfg.enabled),
			wsUrl: String(cfg.wsUrl || 'wss://wss.beatkhana.com').trim(),
			apiUrl: String(cfg.apiUrl || 'https://api.beatkhana.com/api').trim(),
			tournamentSlug: String(cfg.tournamentSlug || '').trim(),
			tournamentGuid: String(cfg.tournamentGuid || '').trim(),
			overlayGuid: String(cfg.overlayGuid || '').trim(),
			matchGuid: String(cfg.matchGuid || '').trim(),
			oauthClientId: String(cfg.oauthClientId || '').trim(),
			oauthClientSecret: String(cfg.oauthClientSecret || '').trim(),
			oauthScopes: String(cfg.oauthScopes || 'ws:read rest:read tournamentassistant').trim(),
			taHost: String(cfg.taHost || 'server.tournamentassistant.net').trim(),
			taPort: String(cfg.taPort || '8676').trim(),
			authToken: String(cfg.authToken || '').trim(),
			refreshToken: String(cfg.refreshToken || '').trim()
		};

		await fs.writeFile(CONFIG_PATH, JSON.stringify(sanitized, null, 2), 'utf8');
		return json({ saved: true, config: sanitized });
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Failed to save beatkhana.config.json' },
			{ status: 500 }
		);
	}
};
