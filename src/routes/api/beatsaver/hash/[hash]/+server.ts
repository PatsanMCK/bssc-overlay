import { json } from '@sveltejs/kit';
import { fetchWithTimeout } from '$lib/server/jsonConfigStore.mjs';
import type { RequestHandler } from './$types';

const CACHE_TTL_MS = 15 * 60 * 1000;
const CACHE_MAX = 300;
const mapCache = new Map<string, { data: unknown; expiresAt: number }>();

export const GET: RequestHandler = async ({ params, fetch }) => {
	const hash = (params.hash ?? '').trim().toLowerCase();
	if (!/^[a-f0-9]{40}$/.test(hash)) {
		return json({ error: 'Invalid BeatSaver map hash' }, { status: 400 });
	}

	const hit = mapCache.get(hash);
	if (hit && Date.now() <= hit.expiresAt) {
		mapCache.delete(hash);
		mapCache.set(hash, hit);
		return json(hit.data, { headers: { 'Cache-Control': 'public, max-age=900' } });
	}
	if (hit) mapCache.delete(hash);

	try {
		const res = await fetchWithTimeout(
			`https://api.beatsaver.com/maps/hash/${hash}`,
			{ headers: { 'User-Agent': 'BSSC-Overlay/1.0' } },
			8_000,
			fetch
		);
		if (!res.ok) {
			const msg =
				res.status === 404
					? 'Map not found on BeatSaver'
					: `BeatSaver returned HTTP ${res.status}`;
			return json({ error: msg }, { status: res.status });
		}
		const data = await res.json();
		if (mapCache.size >= CACHE_MAX) {
			const oldest = mapCache.keys().next().value;
			if (oldest !== undefined) mapCache.delete(oldest);
		}
		mapCache.set(hash, { data, expiresAt: Date.now() + CACHE_TTL_MS });
		return json(data, { headers: { 'Cache-Control': 'public, max-age=900' } });
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'BeatSaver lookup failed' },
			{ status: 502 }
		);
	}
};
