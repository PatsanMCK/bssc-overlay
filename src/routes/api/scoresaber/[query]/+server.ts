import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, fetch }) => {
	const raw = (params.query ?? '').trim();
	if (!raw) {
		return json({ error: 'Missing query' }, { status: 400 });
	}

	// Extract player ID or handle if full ScoreSaber URL was pasted
	let cleaned = raw;
	const urlMatch = raw.match(/scoresaber\.com\/u\/([^/?#]+)/i);
	if (urlMatch) {
		try {
			cleaned = decodeURIComponent(urlMatch[1]);
		} catch {
			cleaned = urlMatch[1];
		}
	}

	try {
		// Numeric ScoreSaber ID lookup
		if (/^\d{10,}$/.test(cleaned)) {
			const res = await fetch(`https://scoresaber.com/api/player/${cleaned}/basic`);
			if (res.ok) {
				const p = await res.json();
				return json({
					player: {
						scoresaberId: String(p.id),
						name: p.name,
						avatarUrl: p.profilePicture,
						country: p.country,
						globalRank: p.rank,
						countryRank: p.countryRank,
						pp: Math.round((p.pp ?? 0) * 100) / 100
					}
				});
			}
		}

		// Search fallback by username
		const searchRes = await fetch(
			`https://scoresaber.com/api/players?search=${encodeURIComponent(cleaned)}`
		);
		if (!searchRes.ok) {
			return json({ error: 'Player not found on ScoreSaber' }, { status: 404 });
		}
		const data = await searchRes.json();
		const list = Array.isArray(data.players) ? data.players : [];
		const exact =
			list.find((p: any) => String(p.name).toLowerCase() === cleaned.toLowerCase()) ?? list[0];

		if (!exact) {
			return json({ error: 'No matching ScoreSaber player' }, { status: 404 });
		}

		return json({
			player: {
				scoresaberId: String(exact.id),
				name: exact.name,
				avatarUrl: exact.profilePicture,
				country: exact.country,
				globalRank: exact.rank,
				countryRank: exact.countryRank,
				pp: Math.round((exact.pp ?? 0) * 100) / 100
			}
		});
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'ScoreSaber lookup failed' },
			{ status: 502 }
		);
	}
};
