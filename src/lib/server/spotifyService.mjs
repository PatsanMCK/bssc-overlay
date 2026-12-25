// @ts-nocheck
import crypto from 'node:crypto';
import {
	fetchWithTimeout,
	maskSecret,
	parseRetryAfterSec,
	readJsonConfigCached,
	updateJsonConfigAtomic
} from './jsonConfigStore.mjs';

const SPOTIFY_ACCOUNTS_URL = 'https://accounts.spotify.com';
const SPOTIFY_API_BASE = 'https://api.spotify.com/v1';
const SPOTIFY_CONFIG_FILE = 'spotify.config.json';
const SPOTIFY_SCOPES =
	'user-read-currently-playing user-read-playback-state user-modify-playback-state';
const POLL_INTERVAL_MS = 3000;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

function getRuntime() {
	if (!globalThis.__bsscSpotifyRuntime) {
		globalThis.__bsscSpotifyRuntime = {
			timer: null,
			polling: null,
			refreshPromise: null,
			refreshPromiseGen: -1,
			configGen: 0,
			retryAfterUntilMs: 0,
			oauthStates: new Map(),
			autoPausedByOverlay: false,
			autoPausedAtMs: 0,
			sceneActionSeq: 0,
			sceneActionTimer: null,
			followupPollTimers: new Set(),
			lastSceneActive: null,
			latestAutoResume: true,
			lastBroadcastLive: null,
			live: {
				configured: false,
				connected: false,
				enabled: false,
				status: 'disabled',
				error: null,
				accountName: null,
				autoPaused: false,
				track: null,
				fetchedAtMs: 0,
				updatedAtMs: 0
			}
		};
	}
	return globalThis.__bsscSpotifyRuntime;
}

function normalizeSpotifyConfig(parsed) {
	return {
		enabled: Boolean(parsed?.enabled),
		clientId: String(parsed?.clientId || '').trim(),
		clientSecret: String(parsed?.clientSecret || '').trim(),
		redirectUri: String(parsed?.redirectUri || '').trim(),
		accessToken: String(parsed?.accessToken || '').trim(),
		refreshToken: String(parsed?.refreshToken || '').trim(),
		expiresAtMs: Number(parsed?.expiresAtMs || 0) || 0,
		accountName: String(parsed?.accountName || '').trim(),
		grantedScopes: String(parsed?.grantedScopes || '').trim()
	};
}

async function readSpotifyConfig() {
	return readJsonConfigCached(SPOTIFY_CONFIG_FILE, normalizeSpotifyConfig);
}

function scheduleFollowupPoll(delayMs = 350) {
	const runtime = getRuntime();
	if (!runtime.followupPollTimers) runtime.followupPollTimers = new Set();
	const timer = setTimeout(() => {
		runtime.followupPollTimers.delete(timer);
		pollSpotifyNow(true).catch(() => {});
	}, delayMs);
	timer.unref?.();
	runtime.followupPollTimers.add(timer);
}

function broadcastLive(live) {
	getRuntime().lastBroadcastLive = live;
	const hub = globalThis.__bsscWsHub;
	if (hub && typeof hub.broadcastSpotifyLive === 'function') {
		hub.broadcastSpotifyLive(live);
	}
}

function createSpotifyValidationError(message) {
	const err = new Error(message);
	err.status = 400;
	return err;
}

function buildStatusSnapshot(cfg, overrides = {}) {
	const configured = Boolean(cfg.clientId && cfg.clientSecret);
	const connected = Boolean(configured && cfg.refreshToken);
	const now = Date.now();
	return {
		configured,
		connected,
		enabled: Boolean(cfg.enabled),
		status: 'disabled',
		error: null,
		accountName: cfg.accountName || null,
		autoPaused: Boolean(getRuntime().autoPausedByOverlay),
		track: null,
		fetchedAtMs: now,
		updatedAtMs: now,
		...overrides
	};
}

export function suggestSpotifyRedirectUri(request, url) {
	const trustProxy = process.env.TRUST_PROXY === '1';
	const xfProtoParts = trustProxy
		? String(request?.headers?.get?.('x-forwarded-proto') || '')
				.split(',')
				.map((s) => s.trim().toLowerCase())
				.filter(Boolean)
		: [];
	const xfProto = xfProtoParts.length > 0 ? xfProtoParts[xfProtoParts.length - 1] : '';
	const xfHostParts = trustProxy
		? String(request?.headers?.get?.('x-forwarded-host') || '')
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean)
		: [];
	const xfHost = xfHostParts.length > 0 ? xfHostParts[xfHostParts.length - 1] : '';
	const hostHeader = String(request?.headers?.get?.('host') || '').trim();
	const rawHost = xfHost || hostHeader || url?.host || '127.0.0.1:3000';
	const proto = xfProto === 'https' || xfProto === 'http' ? xfProto : url?.protocol?.replace(':', '') || 'http';

	// Spotify prohibits `localhost` redirect URIs and requires explicit loopback HTTP (`127.0.0.1`) or `https://` domains.
	const buildCandidate = (candidateProto, candidateHost) => {
		try {
			const parsed = new URL(`${candidateProto}://${candidateHost}`);
			const lowerHost = parsed.hostname.toLowerCase().replace(/\.+$/, '');
			const isLoopback = lowerHost === 'localhost' || lowerHost === '127.0.0.1' || lowerHost === '[::1]' || lowerHost === '::1';
			if (lowerHost === 'localhost') {
				parsed.hostname = '127.0.0.1';
			}
			parsed.username = '';
			parsed.password = '';
			parsed.protocol = isLoopback ? 'http:' : 'https:';
			parsed.pathname = '/api/spotify/callback';
			parsed.search = '';
			parsed.hash = '';
			const uri = parsed.toString();
			return validateSpotifyRedirectUri(uri).ok ? uri : null;
		} catch {
			return null;
		}
	};

	return (
		buildCandidate(proto, rawHost) ||
		(url?.host ? buildCandidate(url.protocol?.replace(':', '') || 'http', url.host) : null) ||
		'http://127.0.0.1:3000/api/spotify/callback'
	);
}

export function validateSpotifyRedirectUri(rawUri) {
	const trimmed = String(rawUri || '').trim();
	if (!trimmed) {
		return { ok: false, error: 'Redirect URI is required.' };
	}
	let parsed;
	try {
		parsed = new URL(trimmed);
	} catch {
		return { ok: false, error: 'Redirect URI must be a valid URL.' };
	}

	if (parsed.username || parsed.password) {
		return { ok: false, error: 'Redirect URI must not contain embedded credentials.' };
	}
	if (parsed.hash) {
		return { ok: false, error: 'Redirect URI must not contain a #fragment.' };
	}
	if (parsed.pathname !== '/api/spotify/callback') {
		return {
			ok: false,
			error: 'Redirect URI path must be /api/spotify/callback.'
		};
	}

	const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
	if (host === 'localhost') {
		return {
			ok: false,
			error: 'Spotify blocks localhost redirect URIs. Use http://127.0.0.1/... or an https:// URL.'
		};
	}

	const isLoopback = host === '127.0.0.1' || host === '[::1]' || host === '::1';
	if (parsed.protocol === 'https:') {
		return { ok: true, uri: parsed.toString() };
	}
	if (parsed.protocol === 'http:' && isLoopback) {
		return { ok: true, uri: parsed.toString() };
	}

	return {
		ok: false,
		error: 'Spotify requires an https:// Redirect URI (or http://127.0.0.1 for local access).'
	};
}

export async function getSanitizedSpotifyConfig(suggestedRedirectUri = '') {
	const { found, config } = await readSpotifyConfig();
	const runtime = getRuntime();
	return {
		found,
		config: {
			enabled: config.enabled,
			clientId: config.clientId,
			redirectUri: config.redirectUri,
			hasClientSecret: Boolean(config.clientSecret),
			clientSecretMasked: maskSecret(config.clientSecret),
			hasRefreshToken: Boolean(config.refreshToken),
			hasPlaybackControl: config.grantedScopes.split(/\s+/).includes('user-modify-playback-state'),
			accountName: config.accountName || null,
			suggestedRedirectUri
		},
		live: runtime.live
	};
}

export async function updateSpotifyConfig(patch = {}) {
	const runtime = getRuntime();
	const disconnect = Boolean(patch.disconnect);
	const clearSecret = Boolean(patch.clearSecret);
	const incomingSecret = typeof patch.clientSecret === 'string' ? patch.clientSecret.trim() : '';

	let credentialsChanged = false;
	const next = await updateJsonConfigAtomic(SPOTIFY_CONFIG_FILE, normalizeSpotifyConfig, (current) => {
		const resolvedClientSecret = clearSecret
			? ''
			: incomingSecret || current.clientSecret;

		const resolvedClientId =
			typeof patch.clientId === 'string' ? patch.clientId.trim() : current.clientId;
		let resolvedRedirectUri = current.redirectUri;
		if (typeof patch.redirectUri === 'string') {
			const candidate = patch.redirectUri.trim();
			if (candidate) {
				const uriCheck = validateSpotifyRedirectUri(candidate);
				if (!uriCheck.ok) throw createSpotifyValidationError(uriCheck.error);
				resolvedRedirectUri = uriCheck.uri;
			} else {
				resolvedRedirectUri = '';
			}
		}

		const appIdentityChanged =
			(typeof patch.clientId === 'string' && resolvedClientId !== current.clientId) ||
			(incomingSecret && incomingSecret !== current.clientSecret);
		credentialsChanged = disconnect || clearSecret || appIdentityChanged;

		return {
			enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
			clientId: resolvedClientId,
			clientSecret: resolvedClientSecret,
			redirectUri: resolvedRedirectUri,
			accessToken: credentialsChanged ? '' : current.accessToken,
			refreshToken: credentialsChanged ? '' : current.refreshToken,
			expiresAtMs: credentialsChanged ? 0 : current.expiresAtMs,
			accountName: credentialsChanged ? '' : current.accountName,
			grantedScopes: credentialsChanged ? '' : current.grantedScopes
		};
	});
	runtime.configGen += 1;
	runtime.retryAfterUntilMs = 0;

	if (!next.enabled || credentialsChanged) {
		runtime.autoPausedByOverlay = false;
		if (runtime.sceneActionTimer) {
			clearTimeout(runtime.sceneActionTimer);
			runtime.sceneActionTimer = null;
		}
	}

	if (!next.enabled) {
		runtime.live = buildStatusSnapshot(next, { status: 'disabled', track: null });
		broadcastLive(runtime.live);
	} else if (!next.clientId || !next.clientSecret || !next.refreshToken) {
		runtime.live = buildStatusSnapshot(next, { status: 'unauthenticated', track: null });
		broadcastLive(runtime.live);
	} else {
		await pollSpotifyNow(true);
	}

	return next;
}

function pruneOAuthStates(oauthStates) {
	const now = Date.now();
	for (const [key, entry] of oauthStates.entries()) {
		if (!entry || now - entry.createdAtMs > OAUTH_STATE_TTL_MS) {
			oauthStates.delete(key);
		}
	}
	while (oauthStates.size >= 20) {
		const oldest = oauthStates.keys().next().value;
		if (!oldest) break;
		oauthStates.delete(oldest);
	}
}

export async function createSpotifyAuthStart(overrideRedirectUri = '') {
	const { config } = await readSpotifyConfig();
	if (!config.clientId || !config.clientSecret) {
		throw new Error('Save your Spotify Client ID and Client Secret first.');
	}

	const candidateUri = String(overrideRedirectUri || config.redirectUri || '').trim();
	const uriCheck = validateSpotifyRedirectUri(candidateUri);
	if (!uriCheck.ok) {
		throw createSpotifyValidationError(uriCheck.error);
	}

	if (uriCheck.uri !== config.redirectUri) {
		await updateJsonConfigAtomic(SPOTIFY_CONFIG_FILE, normalizeSpotifyConfig, (cur) => ({
			...cur,
			redirectUri: uriCheck.uri
		}));
	}

	const runtime = getRuntime();
	pruneOAuthStates(runtime.oauthStates);

	const state = crypto.randomBytes(24).toString('hex');
	runtime.oauthStates.set(state, {
		createdAtMs: Date.now(),
		redirectUri: uriCheck.uri
	});

	const params = new URLSearchParams({
		response_type: 'code',
		client_id: config.clientId,
		scope: SPOTIFY_SCOPES,
		redirect_uri: uriCheck.uri,
		state,
		show_dialog: 'true'
	});

	return {
		authorizeUrl: `${SPOTIFY_ACCOUNTS_URL}/authorize?${params.toString()}`,
		redirectUri: uriCheck.uri
	};
}

async function exchangeToken(bodyParams, clientId, clientSecret) {
	const authHeader = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
	const res = await fetchWithTimeout(
		`${SPOTIFY_ACCOUNTS_URL}/api/token`,
		{
			method: 'POST',
			headers: {
				Authorization: `Basic ${authHeader}`,
				'Content-Type': 'application/x-www-form-urlencoded'
			},
			body: new URLSearchParams(bodyParams).toString()
		},
		10_000
	);

	const data = await res.json().catch(() => ({}));
	if (!res.ok) {
		const desc = data?.error_description || data?.error || `HTTP ${res.status}`;
		const err = new Error(`Spotify OAuth failed: ${desc}`);
		err.oauthError = data?.error || '';
		throw err;
	}
	return data;
}

async function fetchAccountProfile(accessToken) {
	try {
		const res = await fetchWithTimeout(
			`${SPOTIFY_API_BASE}/me`,
			{ headers: { Authorization: `Bearer ${accessToken}` } },
			8_000
		);
		if (!res.ok) return '';
		const data = await res.json().catch(() => null);
		return String(data?.display_name || data?.id || '').trim();
	} catch {
		return '';
	}
}

async function completeAuthorizationCodeExchange(code, redirectUri) {
	const { config } = await readSpotifyConfig();
	if (!config.clientId || !config.clientSecret) {
		throw new Error('Spotify Client ID and Client Secret are not configured.');
	}

	const tokenData = await exchangeToken(
		{
			grant_type: 'authorization_code',
			code,
			redirect_uri: redirectUri
		},
		config.clientId,
		config.clientSecret
	);

	const accessToken = String(tokenData.access_token || '').trim();
	const refreshToken = String(tokenData.refresh_token || '').trim();
	const expiresInSec = Number(tokenData.expires_in || 3600);
	const expiresAtMs = Date.now() + Math.max(60, expiresInSec) * 1000;
	const accountName = (await fetchAccountProfile(accessToken)) || '';
	const grantedScopes = String(tokenData.scope || SPOTIFY_SCOPES).trim();

	const next = await updateJsonConfigAtomic(SPOTIFY_CONFIG_FILE, normalizeSpotifyConfig, (cur) => ({
		...cur,
		enabled: true,
		redirectUri,
		accessToken,
		refreshToken: refreshToken || (cur.clientId === config.clientId ? cur.refreshToken : ''),
		expiresAtMs,
		accountName: accountName || cur.accountName || '',
		grantedScopes
	}));
	getRuntime().configGen += 1;
	getRuntime().retryAfterUntilMs = 0;
	await pollSpotifyNow(true);
	return next;
}

export async function handleSpotifyOAuthCallback({ code, state, error }) {
	const runtime = getRuntime();
	if (!state || !runtime.oauthStates.has(state)) {
		throw new Error('Invalid or expired OAuth state. Try connecting again.');
	}

	const pending = runtime.oauthStates.get(state);
	runtime.oauthStates.delete(state);

	if (!pending || Date.now() - pending.createdAtMs > OAUTH_STATE_TTL_MS) {
		throw new Error('OAuth state expired. Try connecting again.');
	}
	if (error) {
		throw new Error(`Spotify authorization denied (${error}).`);
	}
	if (!code) {
		throw new Error('Spotify callback did not return an authorization code.');
	}

	return completeAuthorizationCodeExchange(code, pending.redirectUri);
}

export async function exchangeSpotifyManualCode(rawInput, overrideRedirectUri = '') {
	const trimmed = String(rawInput || '').trim();
	if (!trimmed) {
		throw new Error('Paste the redirected URL or authorization code.');
	}

	let code = trimmed;
	if (trimmed.includes('://') || trimmed.includes('code=')) {
		let parsed;
		try {
			const asUrl = trimmed.includes('://')
				? trimmed
				: `http://127.0.0.1/?${trimmed.replace(/^\?/, '')}`;
			parsed = new URL(asUrl);
		} catch {
			throw new Error('Could not parse the pasted callback URL. Paste the full URL or raw code.');
		}
		const errParam = parsed.searchParams.get('error');
		if (errParam) {
			throw new Error(`Spotify authorization denied (${errParam}).`);
		}
		const stateParam = String(parsed.searchParams.get('state') || '').trim();
		if (stateParam) {
			const runtime = getRuntime();
			const pending = runtime.oauthStates.get(stateParam);
			runtime.oauthStates.delete(stateParam);
			if (!pending || Date.now() - pending.createdAtMs > OAUTH_STATE_TTL_MS) {
				throw createSpotifyValidationError('Invalid or expired OAuth state. Try connecting again.');
			}
		}
		code = String(parsed.searchParams.get('code') || '').trim();
	}

	if (!code) {
		throw new Error('Could not find an authorization code in that input.');
	}

	const { config } = await readSpotifyConfig();
	const candidateUri = String(overrideRedirectUri || config.redirectUri || '').trim();
	const uriCheck = validateSpotifyRedirectUri(candidateUri);
	if (!uriCheck.ok) {
		throw createSpotifyValidationError(uriCheck.error);
	}

	return completeAuthorizationCodeExchange(code, uriCheck.uri);
}

async function ensureFreshAccessToken(config, expectedGen) {
	if (config.accessToken && Date.now() < config.expiresAtMs - 60_000) {
		return config;
	}
	if (!config.refreshToken) {
		throw new Error('Spotify account not connected yet.');
	}
	const runtime = getRuntime();
	if (runtime.refreshPromise && runtime.refreshPromiseGen === expectedGen) {
		return runtime.refreshPromise;
	}

	const promise = (async () => {
		try {
			const tokenData = await exchangeToken(
				{
					grant_type: 'refresh_token',
					refresh_token: config.refreshToken
				},
				config.clientId,
				config.clientSecret
			);

			const nextAccess = String(tokenData.access_token || '').trim();
			const nextRefresh = String(tokenData.refresh_token || config.refreshToken).trim();
			const nextExpiresAtMs = Date.now() + Math.max(60, Number(tokenData.expires_in || 3600)) * 1000;
			const nextScopes = String(tokenData.scope || config.grantedScopes || '').trim();

			let updated = {
				...config,
				accessToken: nextAccess,
				refreshToken: nextRefresh,
				expiresAtMs: nextExpiresAtMs,
				grantedScopes: nextScopes
			};
			if (runtime.configGen === expectedGen) {
				updated = await updateJsonConfigAtomic(SPOTIFY_CONFIG_FILE, normalizeSpotifyConfig, (cur) => ({
					...cur,
					accessToken: nextAccess,
					refreshToken: nextRefresh,
					expiresAtMs: nextExpiresAtMs,
					grantedScopes: nextScopes
				}));
			}
			return updated;
		} catch (err) {
			if (err?.oauthError === 'invalid_grant' && runtime.configGen === expectedGen) {
				await updateJsonConfigAtomic(SPOTIFY_CONFIG_FILE, normalizeSpotifyConfig, (cur) => ({
					...cur,
					accessToken: '',
					refreshToken: '',
					expiresAtMs: 0
				}));
			}
			throw err;
		}
	})().finally(() => {
		if (runtime.refreshPromise === promise) {
			runtime.refreshPromise = null;
			runtime.refreshPromiseGen = -1;
		}
	});

	runtime.refreshPromise = promise;
	runtime.refreshPromiseGen = expectedGen;
	return promise;
}

function mapCurrentlyPlayingTrack(data) {
	const item = data?.item;
	if (!item || typeof item !== 'object') return null;

	const artists = Array.isArray(item.artists)
		? item.artists
				.map((a) => String(a?.name || '').trim())
				.filter(Boolean)
				.join(', ')
		: String(item.show?.name || '').trim();

	const albumImages = item.album?.images || item.images || [];
	const albumArtUrl = String(albumImages[1]?.url || albumImages[0]?.url || '').trim();

	return {
		id: String(item.id || item.uri || 'unknown'),
		title: String(item.name || 'Unknown Track'),
		artists: artists || 'Spotify',
		album: String(item.album?.name || item.show?.name || ''),
		albumArtUrl,
		durationMs: Math.max(0, Number(item.duration_ms || 0) || 0),
		progressMs: Math.max(0, Number(data.progress_ms || 0) || 0),
		isPlaying: Boolean(data.is_playing),
		url: String(item.external_urls?.spotify || '')
	};
}

function shouldBroadcast(prev, next, force) {
	if (force) return true;
	if (!prev) return true;
	if (
		prev.status !== next.status ||
		prev.error !== next.error ||
		prev.connected !== next.connected ||
		prev.enabled !== next.enabled ||
		prev.accountName !== next.accountName ||
		Boolean(prev.autoPaused) !== Boolean(next.autoPaused)
	) {
		return true;
	}
	const prevTrack = prev.track;
	const nextTrack = next.track;
	if (Boolean(prevTrack) !== Boolean(nextTrack)) return true;
	if (!prevTrack || !nextTrack) return false;
	if (
		prevTrack.id !== nextTrack.id ||
		prevTrack.title !== nextTrack.title ||
		prevTrack.albumArtUrl !== nextTrack.albumArtUrl ||
		prevTrack.isPlaying !== nextTrack.isPlaying ||
		prevTrack.durationMs !== nextTrack.durationMs
	) {
		return true;
	}
	// Re-sync clients if playback position jumped or drifted by >1.8s (e.g. scrub/loop)
	const elapsedSincePrev = Math.max(0, next.fetchedAtMs - prev.fetchedAtMs);
	const expectedProgress = prevTrack.isPlaying
		? prevTrack.progressMs + elapsedSincePrev
		: prevTrack.progressMs;
	return Math.abs(nextTrack.progressMs - expectedProgress) > 1800;
}

export function getSpotifyLive() {
	return getRuntime().live;
}

async function spotifyFetchWithRefresh(config, endpoint, method = 'GET', expectedGen = getRuntime().configGen) {
	let activeCfg = await ensureFreshAccessToken(config, expectedGen);
	const run = (token) =>
		fetchWithTimeout(
			`${SPOTIFY_API_BASE}${endpoint}`,
			{
				method,
				headers: { Authorization: `Bearer ${token}` }
			},
			10_000
		);
	let res = await run(activeCfg.accessToken);
	if (res.status === 401) {
		activeCfg = await ensureFreshAccessToken({ ...activeCfg, accessToken: '', expiresAtMs: 0 }, expectedGen);
		res = await run(activeCfg.accessToken);
	}
	return { res, activeCfg };
}

export async function pollSpotifyNow(force = false) {
	const runtime = getRuntime();
	if (runtime.polling) {
		if (!force) return runtime.polling;
		await runtime.polling.catch(() => {});
		if (runtime.polling) return runtime.polling;
	}

	runtime.polling = (async () => {
		const gen = runtime.configGen;
		const prev = runtime.live;
		const { config } = await readSpotifyConfig();
		const commit = (cfg, patch) => {
			if (runtime.configGen !== gen) return runtime.live;
			const next = buildStatusSnapshot(cfg, patch);
			runtime.live = next;
			const refLive = runtime.lastBroadcastLive || prev;
			if (shouldBroadcast(refLive, next, force)) broadcastLive(next);
			return next;
		};

		if (!config.enabled) {
			if (!force && prev.status === 'disabled' && !prev.enabled && !prev.error) return prev;
			return commit(config, { status: 'disabled', track: null });
		}
		if (!config.clientId || !config.clientSecret || !config.refreshToken) {
			if (!force && prev.status === 'unauthenticated' && prev.enabled === config.enabled) return prev;
			return commit(config, { status: 'unauthenticated', track: null });
		}
		if (Date.now() < runtime.retryAfterUntilMs && !force) return runtime.live;
		if (Date.now() < runtime.retryAfterUntilMs && force && prev.status === 'error') return runtime.live;

		try {
			const { res, activeCfg } = await spotifyFetchWithRefresh(
				config,
				'/me/player/currently-playing?additional_types=track,episode',
				'GET',
				gen
			);
			if (runtime.configGen !== gen) return runtime.live;

			if (res.status === 204) {
				// Preserve autoPausedByOverlay across Spotify's idle-device 204 timeout so post-match resume still works
				return commit(activeCfg, { status: 'idle', track: null });
			}

			if (res.status === 429) {
				const retryAfterSec = parseRetryAfterSec(res.headers.get('retry-after'), 5, 120, 10);
				runtime.retryAfterUntilMs = Date.now() + retryAfterSec * 1000;
				return commit(activeCfg, {
					status: 'error',
					error: `Spotify rate limited. Retrying in ${retryAfterSec}s.`,
					track: prev?.track ?? null
				});
			}

			if (res.status === 403) {
				return commit(activeCfg, {
					status: 'error',
					error: 'Spotify returned 403. Ensure your Spotify Developer account has Premium and is allowlisted.',
					track: null
				});
			}

			if (!res.ok) {
				const errBody = await res.json().catch(() => ({}));
				return commit(activeCfg, {
					status: 'error',
					error: errBody?.error?.message || `Spotify API HTTP ${res.status}`,
					track: null
				});
			}

			const data = await res.json().catch(() => null);
			const track = mapCurrentlyPlayingTrack(data);
			if (track?.isPlaying && runtime.autoPausedByOverlay && Date.now() - runtime.autoPausedAtMs > 2500) {
				runtime.autoPausedByOverlay = false;
			}
			const now = Date.now();
			return commit(activeCfg, {
				status: !track ? 'idle' : track.isPlaying ? 'playing' : 'paused',
				error: null,
				track,
				fetchedAtMs: now,
				updatedAtMs: now
			});
		} catch (err) {
			if (runtime.configGen !== gen) return runtime.live;
			const { config: latestCfg } = await readSpotifyConfig();
			const unauth = !latestCfg.refreshToken;
			return commit(latestCfg, {
				status: unauth ? 'unauthenticated' : 'error',
				error: unauth ? null : err instanceof Error ? err.message : 'Spotify poll failed',
				track: null
			});
		}
	})().finally(() => {
		runtime.polling = null;
	});

	return runtime.polling;
}

export function startSpotifyPoller() {
	const runtime = getRuntime();
	if (runtime.timer) return;

	pollSpotifyNow(true).catch(() => {
		// Initial best-effort poll
	});

	runtime.timer = setInterval(() => {
		pollSpotifyNow(false).catch(() => {
			// Best-effort background poll
		});
	}, POLL_INTERVAL_MS);
	runtime.timer.unref?.();
}

export function stopSpotifyPoller() {
	const runtime = getRuntime();
	if (runtime.timer) {
		clearInterval(runtime.timer);
		runtime.timer = null;
	}
	if (runtime.sceneActionTimer) {
		clearTimeout(runtime.sceneActionTimer);
		runtime.sceneActionTimer = null;
	}
	if (runtime.followupPollTimers) {
		for (const t of runtime.followupPollTimers) clearTimeout(t);
		runtime.followupPollTimers.clear();
	}
}

async function sendSpotifyPlaybackCommand(action) {
	const { config } = await readSpotifyConfig();
	if (!config.enabled || !config.clientId || !config.clientSecret || !config.refreshToken) {
		return { ok: false, scopeError: false };
	}

	const { res, activeCfg } = await spotifyFetchWithRefresh(config, `/me/player/${action}`, 'PUT');
	if (res.status === 200 || res.status === 204) {
		return { ok: true, scopeError: false, config: activeCfg };
	}

	const errBody = await res.json().catch(() => ({}));
	const msg = String(errBody?.error?.message || '').toLowerCase();
	return { ok: false, scopeError: res.status === 403 && msg.includes('scope'), config: activeCfg };
}

function getTransitionActionDelay(transition, mode) {
	if (transition === 'cut') return 0;
	if (mode === 'pause') {
		return transition === 'shutter' ? 350 : 450;
	}
	return transition === 'shutter' ? 520 : 700;
}

function isSpotifyActiveOnState(state) {
	const s = state?.spotify;
	const scenes = Array.isArray(s?.cornerScenes) ? s.cornerScenes : [];
	return Boolean(s?.cornerEnabled) && scenes.includes(state?.scene);
}

export function handleOverlayStateForSpotify(nextState, prevState) {
	if (!nextState) return;
	const wasActive = prevState ? isSpotifyActiveOnState(prevState) : null;
	const isNowActive = isSpotifyActiveOnState(nextState);
	const spotifySettings = nextState.spotify;

	const runtime = getRuntime();
	runtime.latestAutoResume = spotifySettings?.autoResumeOnActiveScene !== false;

	if (prevState && wasActive === isNowActive) {
		return;
	}
	// On initial server hydration (prevState === null), just record activity without mutating playback
	if (!prevState) {
		runtime.lastSceneActive = isNowActive;
		return;
	}

	runtime.sceneActionSeq = (runtime.sceneActionSeq || 0) + 1;
	const actionSeq = runtime.sceneActionSeq;
	if (runtime.sceneActionTimer) {
		clearTimeout(runtime.sceneActionTimer);
		runtime.sceneActionTimer = null;
	}

	runtime.lastSceneActive = isNowActive;

	if (!isNowActive && spotifySettings?.autoPauseOnInactiveScene !== false) {
		const delay =
			prevState.scene === nextState.scene
				? 0
				: getTransitionActionDelay(nextState.transition, 'pause');
		runtime.sceneActionTimer = setTimeout(async () => {
			runtime.sceneActionTimer = null;
			if (actionSeq !== runtime.sceneActionSeq) return;
			try {
				const { config } = await readSpotifyConfig();
				if (actionSeq !== runtime.sceneActionSeq) return;
				if (!config.enabled || !config.clientId || !config.clientSecret || !config.refreshToken) {
					return;
				}
				if (!runtime.live.fetchedAtMs || Date.now() - runtime.live.fetchedAtMs > 1200) {
					await pollSpotifyNow(true);
				}
				if (actionSeq !== runtime.sceneActionSeq || !runtime.live.track?.isPlaying) return;

				const cmd = await sendSpotifyPlaybackCommand('pause');
				if (cmd.ok) {
					if (actionSeq !== runtime.sceneActionSeq) {
						// Scene became active again while pause was in flight — reconcile against LATEST autoResume flag
						if (runtime.lastSceneActive && runtime.latestAutoResume) {
							const resumed = await sendSpotifyPlaybackCommand('play').catch(() => ({ ok: false }));
							if (resumed.ok) {
								runtime.autoPausedByOverlay = false;
								scheduleFollowupPoll(350);
							} else {
								runtime.autoPausedByOverlay = true;
								runtime.autoPausedAtMs = Date.now();
							}
						} else {
							runtime.autoPausedByOverlay = true;
							runtime.autoPausedAtMs = Date.now();
						}
						return;
					}
					runtime.autoPausedByOverlay = true;
					runtime.autoPausedAtMs = Date.now();
					runtime.live = { ...runtime.live, autoPaused: true };
					broadcastLive(runtime.live);
					scheduleFollowupPoll(350);
				} else if (cmd.scopeError) {
					runtime.live = {
						...runtime.live,
						error: 'Reconnect Spotify to grant playback control (Auto-Pause / Auto-Resume).'
					};
					broadcastLive(runtime.live);
				}
			} catch {
				// Best-effort auto-pause
			}
		}, delay);
	} else if (
		isNowActive &&
		runtime.latestAutoResume &&
		runtime.autoPausedByOverlay
	) {
		const delay =
			prevState.scene === nextState.scene
				? 0
				: getTransitionActionDelay(nextState.transition, 'resume');
		runtime.sceneActionTimer = setTimeout(async () => {
			runtime.sceneActionTimer = null;
			if (actionSeq !== runtime.sceneActionSeq || !runtime.autoPausedByOverlay) return;
			try {
				const cmd = await sendSpotifyPlaybackCommand('play');
				if (cmd.ok) {
					runtime.autoPausedByOverlay = false;
					if (actionSeq !== runtime.sceneActionSeq && !runtime.lastSceneActive) {
						// Scene switched back to inactive while play was in flight — re-pause
						const repause = await sendSpotifyPlaybackCommand('pause').catch(() => ({ ok: false }));
						if (repause.ok) {
							runtime.autoPausedByOverlay = true;
							runtime.autoPausedAtMs = Date.now();
						}
						runtime.live = { ...runtime.live, autoPaused: runtime.autoPausedByOverlay };
						broadcastLive(runtime.live);
						return;
					}
					runtime.live = { ...runtime.live, autoPaused: false };
					broadcastLive(runtime.live);
					scheduleFollowupPoll(350);
				} else {
					// Keep autoPausedByOverlay=true on transient error so next active-scene transition can retry
					if (cmd.scopeError) {
						runtime.autoPausedByOverlay = false;
					}
					runtime.live = {
						...runtime.live,
						autoPaused: runtime.autoPausedByOverlay,
						...(cmd.scopeError
							? { error: 'Reconnect Spotify to grant playback control (Auto-Pause / Auto-Resume).' }
							: {})
					};
					broadcastLive(runtime.live);
				}
			} catch {
				// Preserve autoPausedByOverlay on transient network error
			}
		}, delay);
	}
}
