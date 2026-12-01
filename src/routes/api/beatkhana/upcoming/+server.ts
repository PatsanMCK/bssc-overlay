import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fetchWithTimeout } from '$lib/server/jsonConfigStore.mjs';
import { validateBeatKhanaApiUrl } from '$lib/server/security';
import { parseMatchStartTimeMs } from '$lib/services/beatkhanaProcessor';

export const GET: RequestHandler = async ({ url, request, fetch }) => {
	const slug = (url.searchParams.get('slug') ?? '').trim();
	const urlCheck = validateBeatKhanaApiUrl(url.searchParams.get('apiUrl'));
	if (!urlCheck.ok) {
		return json({ error: urlCheck.error }, { status: 400 });
	}
	const apiUrl = urlCheck.apiUrl;
	const bkAuth = (request.headers.get('x-beatkhana-auth') ?? '').trim();

	if (!slug) {
		return json({ error: 'Missing tournament slug' }, { status: 400 });
	}

	try {
		const headers = bkAuth ? { Authorization: bkAuth } : undefined;
		let res = await fetchWithTimeout(
			`${apiUrl}/tournament/${encodeURIComponent(slug)}?matches=true`,
			{ headers, redirect: 'error' },
			10_000,
			fetch
		);
		if (res.status === 404) {
			res = await fetchWithTimeout(
				`${apiUrl}/tournaments/${encodeURIComponent(slug)}?matches=true`,
				{ headers, redirect: 'error' },
				10_000,
				fetch
			);
		}
		if (!res.ok) {
			return json({ error: `BeatKhana! API returned ${res.status}` }, { status: res.status });
		}
		const data = await res.json();
		const divisions: any[] = Array.isArray(data?.divisions) ? data.divisions : [];
		const allMatches = divisions.flatMap((d) =>
			(d?.brackets ?? []).flatMap((b: any) =>
				(b?.matches ?? []).map((m: any) => ({
					...m,
					bracketName: b?.name ?? d?.name ?? ''
				}))
			)
		);

		const now = Date.now();
		// Prefer scheduled upcoming matches with both sides populated (supports both 2026 match.teams and legacy match.sides)
		const upcoming = allMatches
			.filter((m) => {
				const hasTwoTeams =
					(Array.isArray(m?.teams) && m.teams.length >= 2) ||
					Boolean(m?.sides?.team1 && m?.sides?.team2);
				const hasWinner = Boolean(m?.results?.winner || m?.results?.winnerGuid);
				return hasTwoTeams && !hasWinner;
			})
			.sort((a, b) => {
				const ta = parseMatchStartTimeMs(a.scheduledTime ?? a.startTime) ?? Number.MAX_SAFE_INTEGER;
				const tb = parseMatchStartTimeMs(b.scheduledTime ?? b.startTime) ?? Number.MAX_SAFE_INTEGER;
				return Math.abs(ta - now) - Math.abs(tb - now);
			});

		return json({
			tournamentName: data?.name ?? slug,
			tournamentGuid: data?.guid ?? null,
			upcoming: upcoming.slice(0, 8)
		});
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Failed to fetch tournament matches' },
			{ status: 502 }
		);
	}
};
