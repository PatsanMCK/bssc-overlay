import { json } from '@sveltejs/kit';
import {
	isAllowedSameOriginHeaders,
	isValidProxySecret as _isValidProxySecret,
	resolveProjectPath
} from './jsonConfigStore.mjs';

export { resolveProjectPath };

const MAX_JSON_BODY_BYTES = 512 * 1024;

export function isValidProxySecret(headers: Headers | Record<string, unknown>): boolean {
	return Boolean(_isValidProxySecret(headers));
}

export function isPublicOverlayRequest(pathname: string, method = 'GET'): boolean {
	const p = String(pathname || '');
	const m = String(method || 'GET').toUpperCase();
	if (
		p === '/overlay' ||
		p.startsWith('/overlay/') ||
		p.startsWith('/_app/') ||
		p === '/api/previews' ||
		p.startsWith('/previews/') ||
		p.startsWith('/pools/') ||
		p.startsWith('/favicon') ||
		p.startsWith('/saba-mark') ||
		p === '/logo.png' ||
		p === '/robots.txt'
	) {
		return true;
	}
	if ((m === 'GET' || m === 'HEAD') && (p === '/api/waiting/config' || p === '/api/waiting/events')) {
		return true;
	}
	return false;
}

function isJsonContentType(raw: string | null): boolean {
	if (!raw) return false;
	const mediaType = raw.split(';', 1)[0].trim().toLowerCase();
	return mediaType === 'application/json' || mediaType.endsWith('+json');
}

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
	request: Request,
	maxBytes = MAX_JSON_BODY_BYTES
): Promise<{ ok: true; body: any } | { ok: false; response: Response }> {
	const cl = Number(request.headers.get('content-length') ?? '0');
	if (Number.isFinite(cl) && cl > maxBytes) {
		return { ok: false, response: json({ error: 'Request body too large' }, { status: 413 }) };
	}
	const rawContentType = request.headers.get('content-type');
	if (rawContentType !== null && !isJsonContentType(rawContentType)) {
		return {
			ok: false,
			response: json({ error: 'Content-Type must be application/json' }, { status: 415 })
		};
	}
	try {
		let text: string;
		if (request.body) {
			const reader = request.body.getReader();
			const chunks: Uint8Array[] = [];
			let totalBytes = 0;
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				if (value) {
					totalBytes += value.byteLength;
					if (totalBytes > maxBytes) {
						await reader.cancel().catch(() => {});
						return { ok: false, response: json({ error: 'Request body too large' }, { status: 413 }) };
					}
					chunks.push(value);
				}
			}
			const combined = new Uint8Array(totalBytes);
			let offset = 0;
			for (const c of chunks) {
				combined.set(c, offset);
				offset += c.byteLength;
			}
			text = new TextDecoder().decode(combined);
		} else {
			text = await request.text();
			if (Buffer.byteLength(text, 'utf8') > maxBytes) {
				return { ok: false, response: json({ error: 'Request body too large' }, { status: 413 }) };
			}
		}
		if (rawContentType === null) {
			return {
				ok: false,
				response: json({ error: 'Content-Type must be application/json' }, { status: 415 })
			};
		}
		const body = JSON.parse(text);
		if (!body || typeof body !== 'object' || Array.isArray(body)) {
			return { ok: false, response: json({ error: 'Request body must be a JSON object' }, { status: 400 }) };
		}
		return { ok: true, body };
	} catch {
		return { ok: false, response: json({ error: 'Invalid JSON request body' }, { status: 400 }) };
	}
}

function isDisallowedIpv4Octets(a: number, b: number, c: number, _d: number): boolean {
	if (a === 0 || a === 10 || a === 127 || a >= 224) return true; // 0/8, 10/8, 127/8, 224/4 multicast, 240/4 reserved/broadcast
	if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
	if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
	if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
	if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24 IETF + 192.0.2.0/24 TEST-NET-1
	if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 deprecated 6to4 relay
	if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
	if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
	if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
	if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
	return false;
}

function parseDottedIpv4(ip: string): [number, number, number, number] | null {
	const parts = ip.split('.');
	if (parts.length !== 4) return null;
	const out = [0, 0, 0, 0];
	for (let i = 0; i < 4; i++) {
		if (!/^\d{1,3}$/.test(parts[i])) return null;
		const n = Number(parts[i]);
		if (n < 0 || n > 255) return null;
		out[i] = n;
	}
	return out as [number, number, number, number];
}

function isDisallowedWordsV4(hi: number, lo: number): boolean {
	return isDisallowedIpv4Octets((hi >>> 8) & 0xff, hi & 0xff, (lo >>> 8) & 0xff, lo & 0xff);
}

function parseIpv6Groups(raw: string): Uint16Array | null {
	let addr = raw;
	let v4Tail: [number, number] | null = null;
	const lastColon = addr.lastIndexOf(':');
	if (lastColon >= 0 && addr.indexOf('.', lastColon) >= 0) {
		const v4 = parseDottedIpv4(addr.slice(lastColon + 1));
		if (!v4) return null;
		v4Tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
		addr = addr.slice(0, lastColon + 1) + '0:0';
	}

	const dbl = addr.indexOf('::');
	if (dbl >= 0 && addr.indexOf('::', dbl + 2) >= 0) return null;

	let groups: string[];
	if (dbl >= 0) {
		const left = dbl === 0 ? [] : addr.slice(0, dbl).split(':');
		const right = dbl + 2 === addr.length ? [] : addr.slice(dbl + 2).split(':');
		const missing = 8 - (left.length + right.length);
		if (missing < 1) return null;
		groups = [...left, ...new Array(missing).fill('0'), ...right];
	} else {
		groups = addr.split(':');
	}
	if (groups.length !== 8) return null;

	const out = new Uint16Array(8);
	for (let i = 0; i < 8; i++) {
		const g = groups[i];
		if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
		out[i] = parseInt(g, 16);
	}
	if (v4Tail) {
		out[6] = v4Tail[0];
		out[7] = v4Tail[1];
	}
	return out;
}

export function isDisallowedHost(hostname: string): boolean {
	let h = String(hostname ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
	if (
		!h ||
		h.includes('%') ||
		h === 'localhost' ||
		h.endsWith('.localhost') ||
		h.endsWith('.local') ||
		h.endsWith('.internal')
	) {
		return true;
	}

	// Canonicalize alternate IPv4 notations (octal 0177.0.0.1, hex 0x7f000001, integer 2130706433) via WHATWG URL
	if (!h.includes(':') && /^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,3}$/.test(h)) {
		try {
			h = new URL(`http://${h}`).hostname.toLowerCase();
		} catch {
			return true;
		}
	}

	const v4 = parseDottedIpv4(h);
	if (v4) return isDisallowedIpv4Octets(v4[0], v4[1], v4[2], v4[3]);

	// IPv6 checks ONLY apply when ':' is present so public domains like `fc.beatkhana.com` are never blocked
	if (h.includes(':')) {
		const g = parseIpv6Groups(h);
		if (!g) return true; // Fail closed on malformed IPv6
		const [g0, g1, g2, g3, g4, g5, g6, g7] = g;
		const z03 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0;
		// ::/96 covers :: (unspecified), ::1 (loopback), and deprecated IPv4-compatible ::w.x.y.z
		if (z03 && g4 === 0 && g5 === 0) return true;
		// ::ffff:0:0/96 (IPv4-mapped) and ::ffff:0:0:0/96 (SIIT IPv4-translated)
		if (z03 && g4 === 0 && g5 === 0xffff) return isDisallowedWordsV4(g6, g7);
		if (z03 && g4 === 0xffff && g5 === 0) return isDisallowedWordsV4(g6, g7);
		// NAT64 well-known 64:ff9b::/96 and local 64:ff9b:1::/48
		if (g0 === 0x0064 && g1 === 0xff9b && ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 1)) return true;
		// Discard 100::/64
		if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
		// IETF protocol assignments / Teredo / Benchmarking 2001::/23 and Documentation 2001:db8::/32
		if (g0 === 0x2001 && (g1 < 0x0200 || g1 === 0x0db8)) return true;
		// 6to4 2002::/16 embeds IPv4 in g1:g2
		if (g0 === 0x2002) return isDisallowedWordsV4(g1, g2);
		// ULA fc00::/7, Link-local fe80::/10, Deprecated Site-local fec0::/10, Multicast ff00::/8
		if (
			(g0 & 0xfe00) === 0xfc00 ||
			(g0 & 0xffc0) === 0xfe80 ||
			(g0 & 0xffc0) === 0xfec0 ||
			(g0 & 0xff00) === 0xff00
		) {
			return true;
		}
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

	if (parsed.protocol !== 'https:') {
		return { ok: false, error: 'BeatKhana! API URL must use https://' };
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

	const allowCustom = process.env.ALLOW_CUSTOM_BK_API_HOSTS === '1';
	if (!allowCustom && host !== 'beatkhana.com' && !host.endsWith('.beatkhana.com')) {
		return { ok: false, error: 'BeatKhana! API URL must point to beatkhana.com' };
	}

	return { ok: true, apiUrl: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '') };
}

function isExplicitLoopbackHostname(hostname: string): boolean {
	const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
	return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

export function validateBeatKhanaWsUrl(
	raw: unknown
): { ok: true; wsUrl: string } | { ok: false; error: string } {
	const trimmed = typeof raw === 'string' ? raw.trim() : '';
	const candidate = (trimmed || 'wss://wss.beatkhana.com').replace(/\/+$/, '');

	let parsed: URL;
	try {
		parsed = new URL(candidate);
	} catch {
		return { ok: false, error: 'Invalid BeatKhana! WebSocket URL' };
	}

	if (parsed.username || parsed.password) {
		return { ok: false, error: 'BeatKhana! WebSocket URL must not contain credentials' };
	}
	if (parsed.search || parsed.hash) {
		return {
			ok: false,
			error: 'BeatKhana! WebSocket URL must not contain query parameters or fragments'
		};
	}

	const host = parsed.hostname.toLowerCase();
	const allowCustom = process.env.ALLOW_CUSTOM_BK_API_HOSTS === '1';
	const isLoopback = isExplicitLoopbackHostname(host);

	if (allowCustom && isLoopback) {
		if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
			return { ok: false, error: 'BeatKhana! WebSocket URL must use wss:// (or ws:// on loopback)' };
		}
		return { ok: true, wsUrl: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '') };
	}

	if (parsed.protocol !== 'wss:') {
		return { ok: false, error: 'BeatKhana! WebSocket URL must use wss://' };
	}
	if (isDisallowedHost(host)) {
		return { ok: false, error: 'Disallowed BeatKhana! WebSocket host' };
	}
	if (!allowCustom && host !== 'beatkhana.com' && !host.endsWith('.beatkhana.com')) {
		return { ok: false, error: 'BeatKhana! WebSocket URL must point to beatkhana.com' };
	}

	return { ok: true, wsUrl: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '') };
}
