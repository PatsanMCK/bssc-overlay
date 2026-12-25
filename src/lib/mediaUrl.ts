const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const RASTER_DATA_URI_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const DEFAULT_MAX_URL_LENGTH = 2048;
const DEFAULT_MAX_DATA_URI_BYTES = 512 * 1024;

function isLoopbackHost(hostname: string): boolean {
	const h = hostname.toLowerCase().replace(/\.+$/, '');
	return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

function isBeatKhanaHost(hostname: string): boolean {
	const h = hostname.toLowerCase().replace(/\.+$/, '');
	return h === 'beatkhana.com' || h.endsWith('.beatkhana.com');
}

export function sanitizeMediaUrl(
	raw: unknown,
	fallback = '',
	options?: {
		allowRasterDataUri?: boolean;
		allowHttp?: boolean;
		maxLength?: number;
		maxDataUriBytes?: number;
	}
): string {
	if (typeof raw !== 'string') return fallback;
	const trimmed = raw.trim();
	if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return fallback;

	if (trimmed.slice(0, 5).toLowerCase() === 'data:') {
		if (!options?.allowRasterDataUri) return fallback;
		const maxDataUriBytes =
			typeof options.maxDataUriBytes === 'number' && Number.isFinite(options.maxDataUriBytes) && options.maxDataUriBytes > 0
				? options.maxDataUriBytes
				: DEFAULT_MAX_DATA_URI_BYTES;
		const commaIdx = trimmed.indexOf(',');
		if (commaIdx < 0) return fallback;
		const b64Len = trimmed.length - commaIdx - 1;
		const approxBytes = Math.ceil((b64Len * 3) / 4);
		if (approxBytes > maxDataUriBytes || trimmed.length > Math.ceil((maxDataUriBytes * 4) / 3) + 64) {
			return fallback;
		}
		if (!RASTER_DATA_URI_RE.test(trimmed)) return fallback;
		return trimmed;
	}

	const maxLength =
		typeof options?.maxLength === 'number' && Number.isFinite(options.maxLength) && options.maxLength > 0
			? options.maxLength
			: DEFAULT_MAX_URL_LENGTH;
	if (trimmed.length > maxLength) return fallback;

	if (trimmed.startsWith('/')) {
		if (trimmed.startsWith('//') || trimmed.includes('\\')) return fallback;
		return trimmed;
	}

	try {
		const parsed = new URL(trimmed);
		if (parsed.username || parsed.password) return fallback;
		if (parsed.protocol === 'https:') {
			return parsed.toString();
		}
		if (parsed.protocol === 'http:') {
			if (options?.allowHttp || isLoopbackHost(parsed.hostname)) {
				return parsed.toString();
			}
			return fallback;
		}
		return fallback;
	} catch {
		return fallback;
	}
}

export function validateBeatKhanaClientUrl(
	raw: unknown,
	kind: 'api' | 'ws'
): { ok: true; url: string } | { ok: false; error: string } {
	const label = kind === 'ws' ? 'WebSocket' : 'API';
	if (typeof raw !== 'string') {
		return { ok: false, error: `Invalid BeatKhana! ${label} URL` };
	}
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 512 || CONTROL_CHAR_RE.test(trimmed)) {
		return { ok: false, error: `Invalid BeatKhana! ${label} URL` };
	}

	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return { ok: false, error: `Invalid BeatKhana! ${label} URL` };
	}

	if (parsed.username || parsed.password) {
		return { ok: false, error: 'BeatKhana! URL must not contain embedded credentials' };
	}

	const loopback = isLoopbackHost(parsed.hostname);
	if (!isBeatKhanaHost(parsed.hostname) && !loopback) {
		return {
			ok: false,
			error: 'BeatKhana! URL host must be beatkhana.com (or localhost for local development)'
		};
	}

	if (kind === 'api') {
		if (parsed.protocol !== 'https:' && !(loopback && parsed.protocol === 'http:')) {
			return {
				ok: false,
				error: 'BeatKhana! API URL must use https:// (or http:// on localhost)'
			};
		}
	} else {
		const secureWs = parsed.protocol === 'wss:' || parsed.protocol === 'https:';
		const localWs = loopback && (parsed.protocol === 'ws:' || parsed.protocol === 'http:');
		if (!secureWs && !localWs) {
			return {
				ok: false,
				error: 'BeatKhana! WebSocket URL must use wss:// or https:// (or ws:// on localhost)'
			};
		}
	}

	const normalized = `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, '');
	return { ok: true, url: normalized };
}

export function validateSpotifyAuthorizeUrl(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 4096 || CONTROL_CHAR_RE.test(trimmed)) return null;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== 'https:') return null;
		if (parsed.hostname.toLowerCase().replace(/\.+$/, '') !== 'accounts.spotify.com') return null;
		if (parsed.username || parsed.password) return null;
		return parsed.toString();
	} catch {
		return null;
	}
}
