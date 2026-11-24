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

async function fetchScoreSaber(
	cleaned: string,
	fetcher: typeof fetch
): Promise<{ player: LookupPlayer; exact: boolean } | null> {
	// 1. Direct numeric ScoreSaber ID lookup
	if (/^\d{10,}$/.test(cleaned)) {
		const res = await fetcher(`https://scoresaber.com/api/player/${cleaned}/basic`);
		if (res.ok) {
			const p = await res.json();
			if (p?.id) {
				const idStr = String(p.id);
				return {
					exact: true,
					player: {
						scoresaberId: idStr,
						platformIds: collectNumericIds(idStr),
						source: 'scoresaber',
						name: p.name,
						avatarUrl: p.profilePicture,
						country: p.country || 'XX',
						globalRank: p.rank ?? 0,
						countryRank: p.countryRank ?? 0,
						pp: Math.round((p.pp ?? 0) * 100) / 100
					}
				};
			}
		}
	}

	// 2. Search ScoreSaber by username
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
	const chosen = exactMatch ?? list[0];
	const idStr = String(chosen.id);

	return {
		exact: Boolean(exactMatch),
		player: {
			scoresaberId: idStr,
			platformIds: collectNumericIds(idStr),
			source: 'scoresaber',
			name: chosen.name,
			avatarUrl: chosen.profilePicture,
			country: chosen.country || 'XX',
			globalRank: chosen.rank ?? 0,
			countryRank: chosen.countryRank ?? 0,
			pp: Math.round((chosen.pp ?? 0) * 100) / 100
		}
	};
}

async function fetchBeatLeader(
	cleaned: string,
	fetcher: typeof fetch
): Promise<{ player: LookupPlayer; exact: boolean } | null> {
	// 1. Direct BeatLeader ID or custom alias lookup (e.g. "mrswicked61905" or "316566")
	const directRes = await fetcher(
		`https://api.beatleader.com/player/${encodeURIComponent(cleaned)}?stats=false`
	);
	if (directRes.ok) {
		const p = await directRes.json();
		if (p?.id) {
			const ids = collectNumericIds(
				p.id,
				p.linkedIds?.steamId,
				p.linkedIds?.oculusPCId,
				p.linkedIds?.questId
			);
			return {
				exact: true,
				player: {
					scoresaberId: ids[0] ?? String(p.id),
					platformIds: ids,
					source: 'beatleader',
					name: p.name,
					avatarUrl: p.avatar,
					country: p.country || 'XX',
					globalRank: p.rank ?? 0,
					countryRank: p.countryRank ?? 0,
					pp: Math.round((p.pp ?? 0) * 100) / 100
				}
			};
		}
	}

	// 2. Search BeatLeader by username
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
	const chosen = exactMatch ?? list[0];
	const ids = collectNumericIds(
		chosen.id,
		chosen.linkedIds?.steamId,
		chosen.linkedIds?.oculusPCId,
		chosen.linkedIds?.questId
	);

	return {
		exact: Boolean(exactMatch),
		player: {
			scoresaberId: ids[0] ?? String(chosen.id),
			platformIds: ids,
			source: 'beatleader',
			name: chosen.name,
			avatarUrl: chosen.avatar,
			country: chosen.country || 'XX',
			globalRank: chosen.rank ?? 0,
			countryRank: chosen.countryRank ?? 0,
			pp: Math.round((chosen.pp ?? 0) * 100) / 100
		}
	};
}

export const GET: RequestHandler = async ({ params, fetch }) => {
	// params.query is already decoded by SvelteKit; avoid double decodeURIComponent throwing URIError on '%'
	const raw = (params.query ?? '').trim();
	if (!raw) {
		return json({ error: 'Missing query' }, { status: 400 });
	}

	// Detect explicit BeatLeader or ScoreSaber profile URLs
	const blUrlMatch = raw.match(/beatleader\.(?:com|xyz)\/u\/([^/?#]+)/i);
	const ssUrlMatch = raw.match(/scoresaber\.com\/u\/([^/?#]+)/i);

	try {
		// Explicit BeatLeader URL -> query BeatLeader first (fallback to ScoreSaber if somehow missing)
		if (blUrlMatch) {
			const handle = safeDecode(blUrlMatch[1]);
			const bl = await fetchBeatLeader(handle, fetch);
			if (bl) return json({ player: bl.player });
			const ss = await fetchScoreSaber(handle, fetch);
			if (ss) return json({ player: ss.player });
			return json({ error: 'Player not found on BeatLeader or ScoreSaber' }, { status: 404 });
		}

		const cleaned = ssUrlMatch ? safeDecode(ssUrlMatch[1]) : raw;

		// Default priority: ScoreSaber first, BeatLeader fallback
		const ss = await fetchScoreSaber(cleaned, fetch);
		if (ss?.exact) {
			return json({ player: ss.player });
		}

		// Check BeatLeader if ScoreSaber had no match or only a loose fuzzy match
		const bl = await fetchBeatLeader(cleaned, fetch);
		if (bl?.exact) {
			return json({ player: bl.player });
		}

		// If neither had an exact match, still honor ScoreSaber priority over BeatLeader
		if (ss) return json({ player: ss.player });
		if (bl) return json({ player: bl.player });

		return json({ error: 'Player not found on ScoreSaber or BeatLeader' }, { status: 404 });
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Player lookup failed' },
			{ status: 502 }
		);
	}
};
