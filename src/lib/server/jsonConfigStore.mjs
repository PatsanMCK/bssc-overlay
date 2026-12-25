// @ts-nocheck
import crypto from 'node:crypto';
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

function getWriteQueueMap() {
	if (!globalThis.__bsscJsonWriteQueues) {
		globalThis.__bsscJsonWriteQueues = new Map();
	}
	return globalThis.__bsscJsonWriteQueues;
}

const STAT_CACHE_TTL_MS = 1000;

export async function readJsonConfigCached(filename, normalize) {
	const cfgPath = resolveProjectPath(filename);
	const cache = getConfigCacheMap();
	const now = Date.now();
	const hit = cache.get(cfgPath);
	if (hit && now - hit.checkedAtMs < STAT_CACHE_TTL_MS && hit.normalize === normalize) {
		return { found: hit.value.found, config: structuredClone(hit.value.config) };
	}
	try {
		const stat = await fs.stat(cfgPath);
		const key = `${cfgPath}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
		if (hit && hit.key === key && hit.normalize === normalize) {
			hit.checkedAtMs = now;
			return { found: hit.value.found, config: structuredClone(hit.value.config) };
		}
		const raw = await fs.readFile(cfgPath, 'utf8');
		const parsed = JSON.parse(raw);
		const value = { found: true, config: normalize(parsed) };
		cache.set(cfgPath, { key, value, normalize, checkedAtMs: now });
		return { found: true, config: structuredClone(value.config) };
	} catch {
		cache.delete(cfgPath);
		return { found: false, config: normalize(null) };
	}
}

async function writeJsonConfigAtomicUnlocked(cfgPath, data) {
	const tmpPath = `${cfgPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}.tmp`;
	const payload = JSON.stringify(data, null, 2);
	try {
		await fs.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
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

export function withConfigWriteLock(filename, fn) {
	const cfgPath = resolveProjectPath(filename);
	const queues = getWriteQueueMap();
	const prev = queues.get(cfgPath) || Promise.resolve();
	const next = prev.catch(() => {}).then(fn);
	const tail = next.catch(() => {});
	queues.set(cfgPath, tail);
	tail.finally(() => {
		if (queues.get(cfgPath) === tail) queues.delete(cfgPath);
	});
	return next;
}

export async function writeJsonConfigAtomic(filename, data) {
	const cfgPath = resolveProjectPath(filename);
	return withConfigWriteLock(filename, () => writeJsonConfigAtomicUnlocked(cfgPath, data));
}

export async function updateJsonConfigAtomic(filename, normalize, updater) {
	const cfgPath = resolveProjectPath(filename);
	return withConfigWriteLock(filename, async () => {
		getConfigCacheMap().delete(cfgPath);
		const { found, config } = await readJsonConfigCached(filename, normalize);
		const updated = await updater(config, found);
		const normalized = normalize(updated);
		await writeJsonConfigAtomicUnlocked(cfgPath, normalized);
		return normalized;
	});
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

function stripPortIfDefault(hostStr, proto) {
	const h = String(hostStr || '').trim().toLowerCase();
	if (!h) return '';
	if (proto === 'https' && h.endsWith(':443')) return h.slice(0, -4);
	if (proto === 'http' && h.endsWith(':80')) return h.slice(0, -3);
	return h;
}

function extractHostname(hostStr) {
	const s = String(hostStr || '').trim();
	if (!s) return '';
	if (s.startsWith('[')) {
		const end = s.indexOf(']');
		return end > 0 ? s.slice(1, end) : s;
	}
	const colon = s.lastIndexOf(':');
	return colon > 0 ? s.slice(0, colon) : s;
}

/**
 * Constant-time verification of the optional reverse-proxy shared secret header.
 * Returns true when BSSC_PROXY_SECRET is unset/empty (dev / single-host default).
 */
export function isValidProxySecret(headers) {
	const expected = String(process.env.BSSC_PROXY_SECRET || '').trim();
	if (!expected) return true;
	let provided = '';
	if (headers && typeof headers.get === 'function') {
		provided = String(headers.get('x-bssc-proxy-secret') || '').trim();
	} else if (headers && typeof headers === 'object') {
		const raw = headers['x-bssc-proxy-secret'];
		provided = String(Array.isArray(raw) ? raw[0] : raw || '').trim();
	}
	if (!provided) return false;
	const a = crypto.createHash('sha256').update(expected, 'utf8').digest();
	const b = crypto.createHash('sha256').update(provided, 'utf8').digest();
	return crypto.timingSafeEqual(a, b) && expected.length === provided.length;
}

/**
 * Shared Origin / Sec-Fetch-Site validation for both SvelteKit API routes and WebSocket upgrades.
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
	if (sfs && sfs !== 'same-origin' && sfs !== 'none') return false;

	const originStr = String(origin || '').trim();
	if (!originStr) return true;

	let parsedOrigin;
	try {
		parsedOrigin = new URL(originStr);
	} catch {
		return false;
	}

	if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
		return false;
	}

	const trustProxy = process.env.TRUST_PROXY === '1';
	const expectedProto =
		(trustProxy ? lastForwardedValue(forwardedProto) : '') ||
		String(urlProtocol || '').replace(':', '').toLowerCase();
	const originProto = parsedOrigin.protocol.replace(':', '').toLowerCase();
	const originHost = stripPortIfDefault(parsedOrigin.host, originProto);

	const allowed = new Set();
	const h = stripPortIfDefault(host, expectedProto || originProto);
	const xfh = trustProxy ? lastForwardedValue(forwardedHost) : '';
	if (xfh) allowed.add(stripPortIfDefault(xfh, expectedProto || originProto));
	if (h) allowed.add(h);
	if (urlHost) allowed.add(stripPortIfDefault(urlHost, expectedProto || originProto));

	let envOriginProto = '';
	if (process.env.ORIGIN) {
		try {
			const envOrigin = new URL(process.env.ORIGIN);
			envOriginProto = envOrigin.protocol.replace(':', '').toLowerCase();
			allowed.add(stripPortIfDefault(envOrigin.host, envOriginProto));
		} catch {
			// Ignore malformed ORIGIN env
		}
	}
	if (allowed.size === 0 || !allowed.has(originHost)) return false;

	// Enforce scheme match for non-loopback requests when reverse proxy/URL/ORIGIN scheme is known
	const effectiveProto = expectedProto || envOriginProto;
	if (
		effectiveProto === 'https' &&
		parsedOrigin.protocol === 'http:' &&
		!isLoopbackHost(parsedOrigin.hostname)
	) {
		return false;
	}

	return true;
}
