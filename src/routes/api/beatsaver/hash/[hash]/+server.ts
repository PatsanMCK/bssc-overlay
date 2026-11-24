import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, fetch }) => {
	const hash = (params.hash ?? '').trim().toLowerCase();
	if (!/^[a-f0-9]{40}$/.test(hash)) {
		return json({ error: 'Invalid BeatSaver map hash' }, { status: 400 });
	}

	try {
		const res = await fetch(`https://api.beatsaver.com/maps/hash/${hash}`, {
			headers: { 'User-Agent': 'BSSC-Overlay/1.0' }
		});
		if (!res.ok) {
			return json({ error: 'Map not found on BeatSaver' }, { status: res.status });
		}
		const data = await res.json();
		return json(data);
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'BeatSaver lookup failed' },
			{ status: 502 }
		);
	}
};
