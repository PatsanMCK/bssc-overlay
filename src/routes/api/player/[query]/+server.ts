import { json } from '@sveltejs/kit';
import { collectNumericIds, finiteNonNeg } from '$lib/format';
import { fetchWithTimeout } from '$lib/server/jsonConfigStore.mjs';
import { createTtlLruCache } from '$lib/server/ttlLruCache';
import type { RequestHandler } from './$types';

interface LookupPlayer {
	scoresaberId: string;
	platformIds: string[];
	source: 'scoresaber' | 'beatleader';
	name: string;
	avatarUrl: string;
	country: string;
	pp: number;
}

function safeDecode(val: string): string {
	try {
		return decodeURIComponent(val);
	} catch {
		return val;
	}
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
		pp: Math.round(finiteNonNeg(p.pp) * 100) / 100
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
		pp: Math.round(finiteNonNeg(p.pp) * 100) / 100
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
	fetcher: typeof fetch,
	tryDirectAlias = true,
	signal?: AbortSignal
): Promise<{ player: LookupPlayer; exact: boolean } | null> {
	const init = signal ? { signal } : {};
	// Only hit direct /player/<id> endpoint for numeric IDs or explicit BeatLeader alias lookups
	if (isSafePathSegment(cleaned) && (/^\d{5,}$/.test(cleaned) || (tryDirectAlias && !/\s/.test(cleaned)))) {
		const directRes = await fetchWithTimeout(
			`https://api.beatleader.com/player/${encodeURIComponent(cleaned)}?stats=false`,
			init,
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
		init,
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
const NEGATIVE_CACHE_TTL_MS = 30 * 1000;
const PLAYER_CACHE_MAX = 200;
const MAX_QUERY_LENGTH = 256;
const playerCache = createTtlLruCache<LookupPlayer | null>(PLAYER_CACHE_MAX, PLAYER_CACHE_TTL_MS);

export const GET: RequestHandler = async ({ params, fetch }) => {
	// params.query is already decoded by SvelteKit; avoid double decodeURIComponent throwing URIError on '%'
	const raw = (params.query ?? '').trim();
	if (!raw) {
		return json({ error: 'Missing query' }, { status: 400 });
	}
	if (raw.length > MAX_QUERY_LENGTH) {
		return json({ error: 'Query too long' }, { status: 400 });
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
	if (cleaned.length > MAX_QUERY_LENGTH) {
		return json({ error: 'Query too long' }, { status: 400 });
	}

	const cacheKey = `${mode}:${cleaned.toLowerCase()}`;
	const cached = playerCache.get(cacheKey);
	if (cached !== undefined) {
		if (cached === null) {
			return json({ error: 'Player not found on ScoreSaber or BeatLeader' }, { status: 404 });
		}
		return json({ player: cached }, { headers: { 'Cache-Control': 'public, max-age=300' } });
	}

	try {
		const chosen = await playerCache.coalesce(cacheKey, async () => {
			if (mode === 'bl') {
				const blRes = await Promise.allSettled([fetchBeatLeader(cleaned, fetch, true)]);
				if (blRes[0].status === 'fulfilled' && blRes[0].value) return blRes[0].value.player;
				const ssRes = await Promise.allSettled([fetchScoreSaber(cleaned, fetch)]);
				if (ssRes[0].status === 'fulfilled' && ssRes[0].value) return ssRes[0].value.player;
				if (blRes[0].status === 'rejected' && ssRes[0].status === 'rejected') {
					throw blRes[0].reason;
				}
				return null;
			}
			if (mode === 'ss') {
				const ssRes = await Promise.allSettled([fetchScoreSaber(cleaned, fetch)]);
				if (ssRes[0].status === 'fulfilled' && ssRes[0].value) return ssRes[0].value.player;
				const blRes = await Promise.allSettled([fetchBeatLeader(cleaned, fetch, false)]);
				if (blRes[0].status === 'fulfilled' && blRes[0].value) return blRes[0].value.player;
				if (ssRes[0].status === 'rejected' && blRes[0].status === 'rejected') {
					throw ssRes[0].reason;
				}
				return null;
			}

			// Fast path for numeric platform IDs: try ScoreSaber first so exact Steam/SS IDs never stall on BeatLeader
			if (/^\d{10,}$/.test(cleaned)) {
				const ssRes = await Promise.allSettled([fetchScoreSaber(cleaned, fetch)]);
				if (ssRes[0].status === 'fulfilled' && ssRes[0].value?.exact) {
					return ssRes[0].value.player;
				}
				const blRes = await Promise.allSettled([fetchBeatLeader(cleaned, fetch, false)]);
				if (blRes[0].status === 'fulfilled' && blRes[0].value) return blRes[0].value.player;
				if (ssRes[0].status === 'rejected' && blRes[0].status === 'rejected') {
					throw ssRes[0].reason;
				}
				return null;
			}

			// Race ScoreSaber exact match so we don't block 7-14s on a slow BeatLeader search
			const blAbort = new AbortController();
			const ssPromise = fetchScoreSaber(cleaned, fetch);
			const blPromise = fetchBeatLeader(cleaned, fetch, false, blAbort.signal);
			const fastExact = await new Promise<LookupPlayer | null>((resolve) => {
				let settled = 0;
				const done = () => {
					if (++settled === 2) resolve(null);
				};
				ssPromise.then((res) => {
					if (res?.exact) resolve(res.player);
					else done();
				}, done);
				blPromise.then(done, done);
			});
			if (fastExact) {
				blAbort.abort();
				return fastExact;
			}

			const [ssRes, blRes] = await Promise.allSettled([ssPromise, blPromise]);
			if (ssRes.status === 'rejected' && blRes.status === 'rejected') {
				throw ssRes.reason;
			}
			const ss = ssRes.status === 'fulfilled' ? ssRes.value : null;
			const bl = blRes.status === 'fulfilled' ? blRes.value : null;
			return ss?.exact ? ss.player : bl?.exact ? bl.player : ss?.player ?? bl?.player ?? null;
		});

		if (chosen) {
			playerCache.set(cacheKey, chosen);
			return json({ player: chosen }, { headers: { 'Cache-Control': 'public, max-age=300' } });
		}

		playerCache.set(cacheKey, null, NEGATIVE_CACHE_TTL_MS);
		return json({ error: 'Player not found on ScoreSaber or BeatLeader' }, { status: 404 });
	} catch (err) {
		console.error('[BSSC Player] Lookup failed:', err);
		return json({ error: 'Player lookup failed' }, { status: 502 });
	}
};
