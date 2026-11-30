import { json } from '@sveltejs/kit';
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

function collectNumericIds(...candidates: unknown[]): string[] {
	const out: string[] = [];
	for (const raw of candidates) {
		const trimmed = raw != null ? String(raw).trim() : '';
		if (/^\d+$/.test(trimmed) && !out.includes(trimmed)) {
			out.push(trimmed);
		}
	}
	return out;
}

function toScoreSaberPlayer(p: any): LookupPlayer {
	const idStr = String(p.id);
	return {
		scoresaberId: idStr,
		platformIds: collectNumericIds(idStr),
		source: 'scoresaber',
		name: p.name,
		avatarUrl: p.profilePicture,
		country: p.country || 'XX',
		globalRank: p.rank ?? 0,
		countryRank: p.countryRank ?? 0,
		pp: Math.round((p.pp ?? 0) * 100) / 100
	};
}

function toBeatLeaderPlayer(p: any): LookupPlayer {
	const ids = collectNumericIds(
		p.id,
		p.linkedIds?.steamId,
		p.linkedIds?.oculusPCId,
		p.linkedIds?.questId
	);
	return {
		scoresaberId: ids[0] ?? String(p.id),
		platformIds: ids,
		source: 'beatleader',
		name: p.name,
		avatarUrl: p.avatar,
		country: p.country || 'XX',
		globalRank: p.rank ?? 0,
		countryRank: p.countryRank ?? 0,
		pp: Math.round((p.pp ?? 0) * 100) / 100
	};
}

async function fetchScoreSaber(
	cleaned: string,
	fetcher: typeof fetch
): Promise<{ player: LookupPlayer; exact: boolean } | null> {
	if (/^\d{10,}$/.test(cleaned)) {
		const res = await fetcher(`https://scoresaber.com/api/player/${cleaned}/basic`);
		if (res.ok) {
			const p = await res.json();
			if (p?.id) return { exact: true, player: toScoreSaberPlayer(p) };
		}
	}

	const searchRes = await fetcher(
		`https://scoresaber.com/api/players?search=${encodeURIComponent(cleaned)}`
	);
	if (!searchRes.ok) return null;

	const data = await searchRes.json();
	const list: any[] = Array.isArray(data.players) ? data.players : [];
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
	const directRes = await fetcher(
		`https://api.beatleader.com/player/${encodeURIComponent(cleaned)}?stats=false`
	);
	if (directRes.ok) {
		const p = await directRes.json();
		if (p?.id) return { exact: true, player: toBeatLeaderPlayer(p) };
	}

	const searchRes = await fetcher(
		`https://api.beatleader.com/players?search=${encodeURIComponent(cleaned)}&count=10`
	);
	if (!searchRes.ok) return null;

	const data = await searchRes.json();
	const list: any[] = Array.isArray(data.data) ? data.data : [];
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

function getCachedPlayer(key: string): LookupPlayer | null {
	const hit = playerCache.get(key);
	if (!hit) return null;
	if (Date.now() > hit.expiresAt) {
		playerCache.delete(key);
		return null;
	}
	return hit.player;
}

function setCachedPlayer(key: string, player: LookupPlayer) {
	if (playerCache.has(key)) playerCache.delete(key);
	else if (playerCache.size >= PLAYER_CACHE_MAX) {
		const oldest = playerCache.keys().next().value;
		if (oldest !== undefined) playerCache.delete(oldest);
	}
	playerCache.set(key, { player, expiresAt: Date.now() + PLAYER_CACHE_TTL_MS });
}

export const GET: RequestHandler = async ({ params, fetch }) => {
	// params.query is already decoded by SvelteKit; avoid double decodeURIComponent throwing URIError on '%'
	const raw = (params.query ?? '').trim();
	if (!raw) {
		return json({ error: 'Missing query' }, { status: 400 });
	}

	const cacheKey = raw.toLowerCase();
	const cached = getCachedPlayer(cacheKey);
	if (cached) {
		return json({ player: cached });
	}

	// Detect explicit BeatLeader or ScoreSaber profile URLs
	const blUrlMatch = raw.match(/beatleader\.(?:com|xyz)\/u\/([^/?#]+)/i);
	const ssUrlMatch = raw.match(/scoresaber\.com\/u\/([^/?#]+)/i);

	try {
		// Explicit BeatLeader URL -> query BeatLeader first (fallback to ScoreSaber if missing or errored)
		if (blUrlMatch) {
			const handle = safeDecode(blUrlMatch[1]);
			const bl = await fetchBeatLeader(handle, fetch).catch(() => null);
			if (bl) {
				setCachedPlayer(cacheKey, bl.player);
				return json({ player: bl.player });
			}
			const ss = await fetchScoreSaber(handle, fetch).catch(() => null);
			if (ss) {
				setCachedPlayer(cacheKey, ss.player);
				return json({ player: ss.player });
			}
			return json({ error: 'Player not found on BeatLeader or ScoreSaber' }, { status: 404 });
		}

		const cleaned = ssUrlMatch ? safeDecode(ssUrlMatch[1]) : raw;

		// Query ScoreSaber & BeatLeader concurrently; survive single-provider outages via allSettled
		const [ssRes, blRes] = await Promise.allSettled([
			fetchScoreSaber(cleaned, fetch),
			fetchBeatLeader(cleaned, fetch)
		]);
		if (ssRes.status === 'rejected' && blRes.status === 'rejected') {
			throw ssRes.reason;
		}
		const ss = ssRes.status === 'fulfilled' ? ssRes.value : null;
		const bl = blRes.status === 'fulfilled' ? blRes.value : null;

		const chosen = ss?.exact ? ss.player : bl?.exact ? bl.player : ss?.player ?? bl?.player ?? null;
		if (chosen) {
			setCachedPlayer(cacheKey, chosen);
			return json({ player: chosen });
		}

		return json({ error: 'Player not found on ScoreSaber or BeatLeader' }, { status: 404 });
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Player lookup failed' },
			{ status: 502 }
		);
	}
};
