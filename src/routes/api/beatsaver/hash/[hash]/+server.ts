import { json } from '@sveltejs/kit';
import { fetchWithTimeout } from '$lib/server/jsonConfigStore.mjs';
import { createTtlLruCache } from '$lib/server/ttlLruCache';
import type { RequestHandler } from './$types';

const CACHE_TTL_MS = 15 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 60 * 1000;
const CACHE_MAX = 300;
const mapCache = createTtlLruCache<{ ok: true; data: unknown } | { ok: false; status: number; error: string }>(
	CACHE_MAX,
	CACHE_TTL_MS
);

export const GET: RequestHandler = async ({ params, fetch }) => {
	const hash = (params.hash ?? '').trim().toLowerCase();
	if (!/^[a-f0-9]{40}$/.test(hash)) {
		return json({ error: 'Invalid BeatSaver map hash' }, { status: 400 });
	}

	const hit = mapCache.get(hash);
	if (hit) {
		return hit.ok
			? json(hit.data, { headers: { 'Cache-Control': 'public, max-age=900' } })
			: json({ error: hit.error }, { status: hit.status });
	}

	try {
		const outcome = await mapCache.coalesce(hash, async () => {
			const res = await fetchWithTimeout(
				`https://api.beatsaver.com/maps/hash/${hash}`,
				{ headers: { 'User-Agent': 'BSSC-Overlay/1.0' } },
				8_000,
				fetch
			);
			if (!res.ok) {
				const error =
					res.status === 404
						? 'Map not found on BeatSaver'
						: `BeatSaver returned HTTP ${res.status}`;
				const miss = { ok: false as const, status: res.status, error };
				if (res.status === 404) {
					mapCache.set(hash, miss, NEGATIVE_CACHE_TTL_MS);
				}
				return miss;
			}
			const data = await res.json();
			const ok = { ok: true as const, data };
			mapCache.set(hash, ok, CACHE_TTL_MS);
			return ok;
		});

		return outcome.ok
			? json(outcome.data, { headers: { 'Cache-Control': 'public, max-age=900' } })
			: json({ error: outcome.error }, { status: outcome.status });
	} catch (err) {
		console.error('[BSSC BeatSaver] Hash lookup failed:', err);
		return json({ error: 'BeatSaver lookup failed' }, { status: 502 });
	}
};
