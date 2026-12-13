import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fetchWithTimeout } from '$lib/server/jsonConfigStore.mjs';
import { validateBeatKhanaApiUrl } from '$lib/server/security';
import { createTtlLruCache } from '$lib/server/ttlLruCache';
import { parseMatchStartTimeMs } from '$lib/services/beatkhanaProcessor';

const hostPathPreference = new Map<string, 'tournament' | 'tournaments'>();
const upcomingCache = createTtlLruCache<unknown>(32, 10_000);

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

	const cacheKey = `${apiUrl}|${slug}|${bkAuth ? 'auth' : 'pub'}`;
	const cached = upcomingCache.get(cacheKey);
	if (cached) {
		return json(cached);
	}

	try {
		const headers = bkAuth ? { Authorization: bkAuth } : undefined;
		const preferred = hostPathPreference.get(apiUrl) ?? 'tournament';
		const fallback = preferred === 'tournament' ? 'tournaments' : 'tournament';

		let res = await fetchWithTimeout(
			`${apiUrl}/${preferred}/${encodeURIComponent(slug)}?matches=true`,
			{ headers, redirect: 'error' },
			10_000,
			fetch
		);
		if (res.status === 404) {
			res = await fetchWithTimeout(
				`${apiUrl}/${fallback}/${encodeURIComponent(slug)}?matches=true`,
				{ headers, redirect: 'error' },
				10_000,
				fetch
			);
			if (res.ok) hostPathPreference.set(apiUrl, fallback);
		} else if (res.ok) {
			hostPathPreference.set(apiUrl, preferred);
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
			.map((m) => {
				const t = parseMatchStartTimeMs(m.scheduledTime ?? m.startTime);
				return { m, dist: t === null ? Number.MAX_SAFE_INTEGER : Math.abs(t - now) };
			})
			.sort((a, b) => a.dist - b.dist)
			.map((x) => x.m);

		const payload = {
			tournamentName: data?.name ?? slug,
			tournamentGuid: data?.guid ?? null,
			upcoming: upcoming.slice(0, 8)
		};
		upcomingCache.set(cacheKey, payload);
		return json(payload);
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Failed to fetch tournament matches' },
			{ status: 502 }
		);
	}
};
