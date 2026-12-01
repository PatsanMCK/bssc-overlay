import type { BeatKhanaRuntimeConfig } from '$lib/types';
import { readJsonConfigCached, writeJsonConfigAtomic } from './jsonConfigStore.mjs';

const CONFIG_FILE = 'beatkhana.config.json';

export async function readBeatKhanaConfig(): Promise<{
	found: boolean;
	config: Partial<BeatKhanaRuntimeConfig>;
}> {
	return readJsonConfigCached(CONFIG_FILE, (parsed: unknown) =>
		parsed && typeof parsed === 'object' && !Array.isArray(parsed)
			? (parsed as Partial<BeatKhanaRuntimeConfig>)
			: {}
	);
}

export function sanitizeBeatKhanaConfigForClient(
	cfg: Partial<BeatKhanaRuntimeConfig>
): Partial<BeatKhanaRuntimeConfig> {
	return {
		...cfg,
		hasAuthToken: Boolean(cfg.authToken),
		hasRefreshToken: Boolean(cfg.refreshToken),
		hasClientSecret: Boolean(cfg.oauthClientSecret),
		refreshToken: '',
		oauthClientSecret: ''
	};
}

export async function updateBeatKhanaConfig(
	incoming: Partial<BeatKhanaRuntimeConfig>,
	opts?: { clearToken?: boolean; clearClientSecret?: boolean }
): Promise<Partial<BeatKhanaRuntimeConfig>> {
	const { config: current } = await readBeatKhanaConfig();

	const clearToken = Boolean(opts?.clearToken);
	const clearClientSecret = Boolean(opts?.clearClientSecret);

	const nextAuthToken =
		typeof incoming.authToken === 'string' ? incoming.authToken.trim() : '';
	const nextRefreshToken =
		typeof incoming.refreshToken === 'string' ? incoming.refreshToken.trim() : '';
	const nextClientSecret =
		typeof incoming.oauthClientSecret === 'string' ? incoming.oauthClientSecret.trim() : '';

	const resolvedAuthToken = clearToken ? '' : nextAuthToken || String(current.authToken || '').trim();
	const resolvedRefreshToken = clearToken
		? ''
		: nextRefreshToken || String(current.refreshToken || '').trim();
	const resolvedClientSecret = clearClientSecret
		? ''
		: nextClientSecret || String(current.oauthClientSecret || '').trim();

	const merged: Partial<BeatKhanaRuntimeConfig> = {
		enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : Boolean(current.enabled),
		wsUrl: String(incoming.wsUrl ?? current.wsUrl ?? 'wss://wss.beatkhana.com').trim() || 'wss://wss.beatkhana.com',
		apiUrl:
			String(incoming.apiUrl ?? current.apiUrl ?? 'https://api.beatkhana.com/api').trim() ||
			'https://api.beatkhana.com/api',
		tournamentSlug: String(incoming.tournamentSlug ?? current.tournamentSlug ?? '').trim(),
		tournamentGuid: String(incoming.tournamentGuid ?? current.tournamentGuid ?? '').trim(),
		overlayGuid: String(incoming.overlayGuid ?? current.overlayGuid ?? '').trim(),
		matchGuid: String(incoming.matchGuid ?? current.matchGuid ?? '').trim(),
		oauthClientId: String(incoming.oauthClientId ?? current.oauthClientId ?? '').trim(),
		oauthClientSecret: resolvedClientSecret,
		oauthScopes:
			String(
				incoming.oauthScopes ?? current.oauthScopes ?? 'ws:read rest:read tournamentassistant'
			).trim() || 'ws:read rest:read tournamentassistant',
		authToken: resolvedAuthToken,
		refreshToken: resolvedRefreshToken
	};

	await writeJsonConfigAtomic(CONFIG_FILE, merged);

	return merged;
}
