import type { BeatKhanaRuntimeConfig } from '$lib/types';
import { readJsonConfigCached, updateJsonConfigAtomic } from './jsonConfigStore.mjs';
import { validateBeatKhanaApiUrl, validateBeatKhanaWsUrl } from './security';

const CONFIG_FILE = 'beatkhana.config.json';

function normalizeBeatKhanaFile(parsed: unknown): Partial<BeatKhanaRuntimeConfig> {
	return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
		? (parsed as Partial<BeatKhanaRuntimeConfig>)
		: {};
}

export async function readBeatKhanaConfig(): Promise<{
	found: boolean;
	config: Partial<BeatKhanaRuntimeConfig>;
}> {
	return readJsonConfigCached(CONFIG_FILE, normalizeBeatKhanaFile);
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
	const clearToken = Boolean(opts?.clearToken);
	const clearClientSecret = Boolean(opts?.clearClientSecret);

	const nextAuthToken =
		typeof incoming.authToken === 'string' ? incoming.authToken.trim() : '';
	const nextRefreshToken =
		typeof incoming.refreshToken === 'string' ? incoming.refreshToken.trim() : '';
	const nextClientSecret =
		typeof incoming.oauthClientSecret === 'string' ? incoming.oauthClientSecret.trim() : '';

	return updateJsonConfigAtomic(CONFIG_FILE, normalizeBeatKhanaFile, (current: Partial<BeatKhanaRuntimeConfig>) => {
		const resolvedAuthToken = clearToken ? '' : nextAuthToken || String(current.authToken || '').trim();
		const resolvedRefreshToken = clearToken
			? ''
			: nextRefreshToken || String(current.refreshToken || '').trim();
		const resolvedClientSecret = clearClientSecret
			? ''
			: nextClientSecret || String(current.oauthClientSecret || '').trim();

		const wsCheck = validateBeatKhanaWsUrl(incoming.wsUrl ?? current.wsUrl ?? 'wss://wss.beatkhana.com');
		if (!wsCheck.ok) {
			const err = new Error(wsCheck.error) as Error & { status?: number };
			err.status = 400;
			throw err;
		}
		const apiCheck = validateBeatKhanaApiUrl(incoming.apiUrl ?? current.apiUrl ?? 'https://api.beatkhana.com/api');
		if (!apiCheck.ok) {
			const err = new Error(apiCheck.error) as Error & { status?: number };
			err.status = 400;
			throw err;
		}

		return {
			enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : Boolean(current.enabled),
			wsUrl: wsCheck.wsUrl,
			apiUrl: apiCheck.apiUrl,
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
	});
}
