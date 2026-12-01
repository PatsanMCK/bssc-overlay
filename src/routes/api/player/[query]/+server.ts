import { json } from '@sveltejs/kit';
import { collectNumericIds } from '$lib/format';
import { fetchWithTimeout } from '$lib/server/jsonConfigStore.mjs';
import type { RequestHandler } from './$types';

interface LookupPlayer {
	scoresaberId: string;
	platformIds: string[];
	source: 'scoresaber' | 'beatleader';
	name: string;
	avatarUrl: string;
	country: string;
	globalRank: number;
	countryRank: number;
	pp: number;
}

function safeDecode(val: string): string {
	try {
		return decodeURIComponent(val);
	} catch {
		return val;
	}
}

function safeNum(raw: unknown): number {
	const n = Number(raw);
	return Number.isFinite(n) ? n : 0;
}

function toScoreSaberPlayer(p: any): LookupPlayer {
	const idStr = String(p.id);
	return {
		scoresaberId: idStr,
		platformIds: collectNumericIds(idStr),
		source: 'scoresaber',
		name: String(p.name ?? ''),
		avatarUrl: String(p.profilePicture ?? ''),
		country: String(p.country || 'XX'),
		globalRank: Math.floor(safeNum(p.rank)),
		countryRank: Math.floor(safeNum(p.countryRank)),
		pp: Math.round(safeNum(p.pp) * 100) / 100
	};
}

function toBeatLeaderPlayer(p: any): LookupPlayer {
	// Prefer linked Steam ID for scoresaberId so ScoreSaber/ReplayCompositor get the canonical platform ID
	const ids = collectNumericIds(
		p.linkedIds?.steamId,
		p.id,
		p.linkedIds?.oculusPCId,
		p.linkedIds?.questId
	);
	return {
		scoresaberId: ids[0] ?? String(p.id),
		platformIds: ids,
		source: 'beatleader',
		name: String(p.name ?? ''),
		avatarUrl: String(p.avatar ?? ''),
		country: String(p.country || 'XX'),
		globalRank: Math.floor(safeNum(p.rank)),
		countryRank: Math.floor(safeNum(p.countryRank)),
		pp: Math.round(safeNum(p.pp) * 100) / 100
	};
}

function isSafePathSegment(seg: string): boolean {
	return Boolean(seg) && seg !== '.' && seg !== '..' && !seg.includes('/') && !seg.includes('\\');
}

async function fetchScoreSaber(
	cleaned: string,
	fetcher: typeof fetch
): Promise<{ player: LookupPlayer; exact: boolean } | null> {
	if (/^\d{10,}$/.test(cleaned)) {
		const res = await fetchWithTimeout(
			`https://scoresaber.com/api/player/${cleaned}/basic`,
			{},
			7_000,
			fetcher
		);
		if (res.ok) {
			const p = await res.json().catch(() => null);
			if (p?.id) return { exact: true, player: toScoreSaberPlayer(p) };
		}
		return null;
	}

	const searchRes = await fetchWithTimeout(
		`https://scoresaber.com/api/players?search=${encodeURIComponent(cleaned)}`,
		{},
		7_000,
		fetcher
	);
	if (!searchRes.ok) return null;

	const data = await searchRes.json().catch(() => null);
	const list: any[] = Array.isArray(data?.players) ? data.players : [];
	if (list.length === 0) return null;

	const exactMatch = list.find(
		(p) => String(p.name ?? '').toLowerCase() === cleaned.toLowerCase()
	);
	return { exact: Boolean(exactMatch), player: toScoreSaberPlayer(exactMatch ?? list[0]) };
}

async function fetchBeatLeader(
	cleaned: string,
	fetcher: typeof fetch
): Promise<{ player: LookupPlayer; exact: boolean } | null> {
	// Only hit direct /player/<id> endpoint for numeric IDs or safe non-traversal single-token aliases
	if (isSafePathSegment(cleaned) && (/^\d{5,}$/.test(cleaned) || !/\s/.test(cleaned))) {
		const directRes = await fetchWithTimeout(
			`https://api.beatleader.com/player/${encodeURIComponent(cleaned)}?stats=false`,
			{},
			7_000,
			fetcher
		);
		if (directRes.ok) {
			const p = await directRes.json().catch(() => null);
			if (p?.id) return { exact: true, player: toBeatLeaderPlayer(p) };
		}
		if (/^\d{10,}$/.test(cleaned)) return null;
	}

	const searchRes = await fetchWithTimeout(
		`https://api.beatleader.com/players?search=${encodeURIComponent(cleaned)}&count=10`,
		{},
		7_000,
		fetcher
	);
	if (!searchRes.ok) return null;

	const data = await searchRes.json().catch(() => null);
	const list: any[] = Array.isArray(data?.data) ? data.data : [];
	if (list.length === 0) return null;

	const lower = cleaned.toLowerCase();
	const exactMatch = list.find(
		(p) =>
			String(p.name ?? '').toLowerCase() === lower ||
			String(p.alias ?? '').toLowerCase() === lower
	);
	return { exact: Boolean(exactMatch), player: toBeatLeaderPlayer(exactMatch ?? list[0]) };
}

const PLAYER_CACHE_TTL_MS = 5 * 60 * 1000;
const PLAYER_CACHE_MAX = 200;
const playerCache = new Map<string, { player: LookupPlayer; expiresAt: number }>();
const inFlight = new Map<string, Promise<LookupPlayer | null>>();

function getCachedPlayer(key: string): LookupPlayer | null {
	const hit = playerCache.get(key);
	if (!hit) return null;
	if (Date.now() > hit.expiresAt) {
		playerCache.delete(key);
		return null;
	}
	// True LRU recency bump
	playerCache.delete(key);
	playerCache.set(key, hit);
	return hit.player;
}

function setCachedPlayer(key: string, player: LookupPlayer) {
	if (playerCache.has(key)) playerCache.delete(key);
	else if (playerCache.size >= PLAYER_CACHE_MAX) {
		const now = Date.now();
		for (const [k, v] of playerCache) {
			if (now > v.expiresAt) playerCache.delete(k);
		}
		if (playerCache.size >= PLAYER_CACHE_MAX) {
			const oldest = playerCache.keys().next().value;
			if (oldest !== undefined) playerCache.delete(oldest);
		}
	}
	playerCache.set(key, { player, expiresAt: Date.now() + PLAYER_CACHE_TTL_MS });
}

export const GET: RequestHandler = async ({ params, fetch }) => {
	// params.query is already decoded by SvelteKit; avoid double decodeURIComponent throwing URIError on '%'
	const raw = (params.query ?? '').trim();
	if (!raw) {
		return json({ error: 'Missing query' }, { status: 400 });
	}

	const blUrlMatch = raw.match(/beatleader\.(?:com|xyz)\/u\/([^/?#]+)/i);
	const ssUrlMatch = raw.match(/scoresaber\.com\/u\/([^/?#]+)/i);
	const mode = blUrlMatch ? 'bl' : ssUrlMatch ? 'ss' : 'any';
	const cleaned = blUrlMatch
		? safeDecode(blUrlMatch[1]).trim()
		: ssUrlMatch
			? safeDecode(ssUrlMatch[1]).trim()
			: raw;
	if (!cleaned) {
		return json({ error: 'Missing query' }, { status: 400 });
	}

	const cacheKey = `${mode}:${cleaned.toLowerCase()}`;
	const cached = getCachedPlayer(cacheKey);
	if (cached) {
		return json({ player: cached }, { headers: { 'Cache-Control': 'public, max-age=300' } });
	}

	try {
		let pending = inFlight.get(cacheKey);
		if (!pending) {
			pending = (async () => {
				if (mode === 'bl') {
					const bl = await fetchBeatLeader(cleaned, fetch).catch(() => null);
					if (bl) return bl.player;
					const ss = await fetchScoreSaber(cleaned, fetch).catch(() => null);
					return ss?.player ?? null;
				}
				if (mode === 'ss') {
					const ss = await fetchScoreSaber(cleaned, fetch).catch(() => null);
					if (ss) return ss.player;
					const bl = await fetchBeatLeader(cleaned, fetch).catch(() => null);
					return bl?.player ?? null;
				}
				const [ssRes, blRes] = await Promise.allSettled([
					fetchScoreSaber(cleaned, fetch),
					fetchBeatLeader(cleaned, fetch)
				]);
				if (ssRes.status === 'rejected' && blRes.status === 'rejected') {
					throw ssRes.reason;
				}
				const ss = ssRes.status === 'fulfilled' ? ssRes.value : null;
				const bl = blRes.status === 'fulfilled' ? blRes.value : null;
				return ss?.exact ? ss.player : bl?.exact ? bl.player : ss?.player ?? bl?.player ?? null;
			})().finally(() => {
				inFlight.delete(cacheKey);
			});
			inFlight.set(cacheKey, pending);
		}

		const chosen = await pending;
		if (chosen) {
			setCachedPlayer(cacheKey, chosen);
			return json({ player: chosen }, { headers: { 'Cache-Control': 'public, max-age=300' } });
		}

		return json({ error: 'Player not found on ScoreSaber or BeatLeader' }, { status: 404 });
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Player lookup failed' },
			{ status: 502 }
		);
	}
};
