// @ts-nocheck
import fs from 'node:fs/promises';
import path from 'node:path';

export function resolveProjectPath(...segments) {
	return path.resolve(process.env.BSSC_ROOT_DIR || process.cwd(), ...segments);
}

function getConfigCacheMap() {
	if (!globalThis.__bsscJsonConfigCache) {
		globalThis.__bsscJsonConfigCache = new Map();
	}
	return globalThis.__bsscJsonConfigCache;
}

export async function readJsonConfigCached(filename, normalize) {
	const cfgPath = resolveProjectPath(filename);
	const cache = getConfigCacheMap();
	try {
		const stat = await fs.stat(cfgPath);
		const key = `${cfgPath}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
		const hit = cache.get(cfgPath);
		if (hit && hit.key === key) {
			return hit.value;
		}
		const raw = await fs.readFile(cfgPath, 'utf8');
		const parsed = JSON.parse(raw);
		const value = { found: true, config: normalize(parsed) };
		cache.set(cfgPath, { key, value });
		return value;
	} catch {
		cache.delete(cfgPath);
		return { found: false, config: normalize(null) };
	}
}

export async function writeJsonConfigAtomic(filename, data) {
	const cfgPath = resolveProjectPath(filename);
	const tmpPath = `${cfgPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
	const payload = JSON.stringify(data, null, 2);
	try {
		await fs.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
		try {
			await fs.chmod(tmpPath, 0o600);
		} catch {
			// Ignore chmod errors on platforms without POSIX modes
		}
		await fs.rename(tmpPath, cfgPath);
	} catch (err) {
		try {
			await fs.unlink(tmpPath);
		} catch {
			// Ignore cleanup errors
		}
		throw err;
	}
	getConfigCacheMap().delete(cfgPath);
}

export function invalidateJsonConfigCache(filename) {
	getConfigCacheMap().delete(resolveProjectPath(filename));
}

export function maskSecret(secret) {
	const s = String(secret || '').trim();
	if (!s) return '';
	if (s.length <= 10) return '••••••••';
	return `${s.slice(0, 6)}••••${s.slice(-4)}`;
}

export function isValidDiscordSnowflake(raw) {
	return /^\d{15,22}$/.test(String(raw || '').trim());
}

export function parseRetryAfterSec(headerValue, minSec = 5, maxSec = 120, fallbackSec = 10) {
	const raw = String(headerValue || '').trim();
	if (!raw) return fallbackSec;
	const asNum = Number(raw);
	if (Number.isFinite(asNum)) {
		return Math.max(minSec, Math.min(maxSec, Math.ceil(asNum)));
	}
	const asDateMs = Date.parse(raw);
	if (Number.isFinite(asDateMs)) {
		const diffSec = Math.ceil((asDateMs - Date.now()) / 1000);
		return Math.max(minSec, Math.min(maxSec, diffSec));
	}
	return fallbackSec;
}

export function shallowStringArrayEqual(a, b) {
	const arrA = Array.isArray(a) ? a : [];
	const arrB = Array.isArray(b) ? b : [];
	if (arrA.length !== arrB.length) return false;
	for (let i = 0; i < arrA.length; i++) {
		if (arrA[i] !== arrB[i]) return false;
	}
	return true;
}

export async function fetchWithTimeout(url, init = {}, timeoutMs = 10_000, fetcher = fetch) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
	timer.unref?.();
	const parentSignal = init?.signal;
	const onParentAbort = () => controller.abort(parentSignal?.reason);
	if (parentSignal) {
		if (parentSignal.aborted) {
			clearTimeout(timer);
			controller.abort(parentSignal.reason);
		} else {
			parentSignal.addEventListener('abort', onParentAbort, { once: true });
		}
	}
	try {
		return await fetcher(url, { ...init, signal: controller.signal });
	} finally {
		clearTimeout(timer);
		if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
	}
}

function lastForwardedValue(raw) {
	const parts = String(raw || '')
		.split(',')
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean);
	return parts.length > 0 ? parts[parts.length - 1] : '';
}

function isLoopbackHost(hostname) {
	const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
	return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

/**
 * Shared Origin / Sec-Fetch-Site validation for both SvelteKit API routes and /control/ws upgrades.
 */
export function isAllowedSameOriginHeaders({
	origin,
	secFetchSite,
	host,
	forwardedHost,
	forwardedProto,
	urlHost,
	urlProtocol
}) {
	const sfs = String(secFetchSite || '').trim().toLowerCase();
	if (sfs === 'cross-site') return false;

	const originStr = String(origin || '').trim();
	if (!originStr) return true;

	let parsedOrigin;
	try {
		parsedOrigin = new URL(originStr);
	} catch {
		return false;
	}

	const originHost = parsedOrigin.host.toLowerCase();
	const allowed = new Set();
	const xfh = lastForwardedValue(forwardedHost);
	const h = String(host || '').trim().toLowerCase();
	if (xfh) allowed.add(xfh);
	if (h) allowed.add(h);
	if (urlHost) allowed.add(String(urlHost).trim().toLowerCase());
	if (process.env.ORIGIN) {
		try {
			allowed.add(new URL(process.env.ORIGIN).host.toLowerCase());
		} catch {
			// Ignore malformed ORIGIN env
		}
	}
	if (allowed.size > 0 && !allowed.has(originHost)) return false;

	// Enforce scheme match for non-loopback requests when reverse proxy/URL scheme is known
	const expectedProto = lastForwardedValue(forwardedProto) || String(urlProtocol || '').replace(':', '').toLowerCase();
	if (
		expectedProto === 'https' &&
		parsedOrigin.protocol === 'http:' &&
		!isLoopbackHost(parsedOrigin.hostname)
	) {
		return false;
	}

	return true;
}
