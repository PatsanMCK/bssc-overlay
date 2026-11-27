import { json } from '@sveltejs/kit';
import path from 'node:path';

export function resolveProjectPath(...segments: string[]): string {
	return path.resolve(process.env.BSSC_ROOT_DIR || process.cwd(), ...segments);
}

function getAllowedHosts(request: Request, url?: URL): Set<string> {
	const allowed = new Set<string>();
	const xfh = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim().toLowerCase();
	const host = request.headers.get('host')?.trim().toLowerCase();
	if (xfh) allowed.add(xfh);
	if (host) allowed.add(host);
	if (url?.host) allowed.add(url.host.toLowerCase());
	if (process.env.ORIGIN) {
		try {
			allowed.add(new URL(process.env.ORIGIN).host.toLowerCase());
		} catch {
			// Ignore malformed ORIGIN env
		}
	}
	return allowed;
}

export function assertSameOrigin(request: Request, url?: URL): Response | null {
	const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
	if (secFetchSite === 'cross-site') {
		return json({ error: 'Cross-origin request forbidden' }, { status: 403 });
	}

	const origin = request.headers.get('origin');
	if (origin) {
		try {
			const originHost = new URL(origin).host.toLowerCase();
			const allowed = getAllowedHosts(request, url);
			if (allowed.size > 0 && !allowed.has(originHost)) {
				return json({ error: 'Cross-origin request forbidden' }, { status: 403 });
			}
		} catch {
			return json({ error: 'Invalid Origin header' }, { status: 403 });
		}
	}

	return null;
}

function isDisallowedHost(hostname: string): boolean {
	const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
	if (!h || h === 'localhost' || h === '0.0.0.0' || h === '::1' || h === '::') {
		return true;
	}
	if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) {
		return true;
	}
	const match172 = h.match(/^172\.(\d+)\./);
	if (match172) {
		const second = Number(match172[1]);
		if (second >= 16 && second <= 31) return true;
	}
	if (h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) {
		return true;
	}
	return false;
}

export function validateBeatKhanaApiUrl(
	raw: unknown
): { ok: true; apiUrl: string } | { ok: false; error: string } {
	const trimmed = typeof raw === 'string' ? raw.trim() : '';
	const candidate = (trimmed || 'https://api.beatkhana.com/api').replace(/\/+$/, '');

	let parsed: URL;
	try {
		parsed = new URL(candidate);
	} catch {
		return { ok: false, error: 'Invalid BeatKhana! API URL' };
	}

	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
		return { ok: false, error: 'BeatKhana! API URL must use http or https' };
	}
	if (parsed.username || parsed.password) {
		return { ok: false, error: 'BeatKhana! API URL must not contain credentials' };
	}

	const host = parsed.hostname.toLowerCase();
	if (isDisallowedHost(host)) {
		return { ok: false, error: 'Disallowed BeatKhana! API host' };
	}

	const allowCustom = process.env.ALLOW_CUSTOM_BK_API_HOSTS === '1';
	if (!allowCustom && host !== 'beatkhana.com' && !host.endsWith('.beatkhana.com')) {
		return { ok: false, error: 'BeatKhana! API URL must point to beatkhana.com' };
	}

	return { ok: true, apiUrl: parsed.toString().replace(/\/+$/, '') };
}
