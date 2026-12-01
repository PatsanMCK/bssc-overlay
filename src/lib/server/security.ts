import { json } from '@sveltejs/kit';
import {
	isAllowedSameOriginHeaders,
	resolveProjectPath
} from './jsonConfigStore.mjs';

export { resolveProjectPath };

export function assertSameOrigin(request: Request, url?: URL): Response | null {
	const ok = isAllowedSameOriginHeaders({
		origin: request.headers.get('origin'),
		secFetchSite: request.headers.get('sec-fetch-site'),
		host: request.headers.get('host'),
		forwardedHost: request.headers.get('x-forwarded-host'),
		forwardedProto: request.headers.get('x-forwarded-proto'),
		urlHost: url?.host,
		urlProtocol: url?.protocol
	});
	return ok ? null : json({ error: 'Cross-origin request forbidden' }, { status: 403 });
}

export async function parseJsonBody(
	request: Request
): Promise<{ ok: true; body: any } | { ok: false; response: Response }> {
	try {
		const body = await request.json();
		if (!body || typeof body !== 'object' || Array.isArray(body)) {
			return {
				ok: false,
				response: json({ error: 'Request body must be a JSON object' }, { status: 400 })
			};
		}
		return { ok: true, body };
	} catch {
		return {
			ok: false,
			response: json({ error: 'Invalid JSON request body' }, { status: 400 })
		};
	}
}

function isDisallowedIpv4(ip: string): boolean {
	const parts = ip.split('.').map((p) => Number(p));
	if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
		return false;
	}
	const [a, b] = parts;
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
	return false;
}

export function isDisallowedHost(hostname: string): boolean {
	const h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
	if (
		!h ||
		h === 'localhost' ||
		h.endsWith('.localhost') ||
		h.endsWith('.local') ||
		h.endsWith('.internal') ||
		h === '::1' ||
		h === '::'
	) {
		return true;
	}
	if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) {
		return isDisallowedIpv4(h);
	}
	// IPv6 checks MUST only apply when ':' is present so hostnames like `fc.beatkhana.com` are not falsely blocked
	if (h.includes(':')) {
		// IPv4-mapped IPv6 in dotted (`::ffff:127.0.0.1`) or hex (`::ffff:7f00:1`) form
		const mappedDotted = h.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
		if (mappedDotted) return isDisallowedIpv4(mappedDotted[1]);
		const mappedHex = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
		if (mappedHex) {
			const hi = parseInt(mappedHex[1], 16);
			const lo = parseInt(mappedHex[2], 16);
			const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
			return isDisallowedIpv4(v4);
		}
		// IPv6 ULA fc00::/7 (fc.. / fd..) and link-local fe80::/10 (fe80..febf)
		const firstGroup = h.split(':')[0];
		if (/^f[cd][0-9a-f]{0,2}$/.test(firstGroup)) return true;
		if (/^fe[89ab][0-9a-f]?$/.test(firstGroup)) return true;
		if (/^0*:0*:0*:0*:0*:0*:0*:[01]$/.test(h)) return true;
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
	if (parsed.search || parsed.hash) {
		return { ok: false, error: 'BeatKhana! API URL must not contain query parameters or fragments' };
	}

	const host = parsed.hostname.toLowerCase();
	if (isDisallowedHost(host)) {
		return { ok: false, error: 'Disallowed BeatKhana! API host' };
	}
	if (parsed.protocol !== 'https:') {
		return { ok: false, error: 'BeatKhana! API URL must use https://' };
	}

	const allowCustom = process.env.ALLOW_CUSTOM_BK_API_HOSTS === '1';
	if (!allowCustom && host !== 'beatkhana.com' && !host.endsWith('.beatkhana.com')) {
		return { ok: false, error: 'BeatKhana! API URL must point to beatkhana.com' };
	}

	return { ok: true, apiUrl: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '') };
}
