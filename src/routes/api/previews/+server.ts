import { json } from '@sveltejs/kit';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PREVIEW_VIDEO_EXTENSIONS } from '$lib/previewMedia';
import { resolveProjectPath } from '$lib/server/security';
import { etagMatches } from '$lib/shared/runtimeHelpers.mjs';
import type { PreviewFileInfo } from '$lib/types';
import type { RequestHandler } from './$types';

let dirCache: { dir: string; mtimeMs: number; atMs: number; etag: string; files: PreviewFileInfo[] } | null = null;
const DIR_CACHE_TTL_MS = 10_000;

export const GET: RequestHandler = async ({ request }) => {
	const dir = resolveProjectPath('static', 'previews');
	const now = Date.now();
	const inm = request.headers.get('if-none-match');

	try {
		const dirStat = await fs.stat(dir);
		if (
			dirCache &&
			dirCache.dir === dir &&
			dirCache.mtimeMs === dirStat.mtimeMs &&
			now - dirCache.atMs < DIR_CACHE_TTL_MS
		) {
			if (etagMatches(inm, dirCache.etag)) {
				return new Response(null, { status: 304, headers: { ETag: dirCache.etag, 'Cache-Control': 'no-cache' } });
			}
			return json({ files: dirCache.files }, { headers: { ETag: dirCache.etag, 'Cache-Control': 'no-cache' } });
		}

		const entries = await fs.readdir(dir, { withFileTypes: true });
		const videoEntries = entries.filter(
			(e) =>
				e.isFile() &&
				!e.name.startsWith('.') &&
				PREVIEW_VIDEO_EXTENSIONS.has(path.extname(e.name).toLowerCase())
		);
		const settled = await Promise.allSettled(
			videoEntries.map(async (entry) => {
				const stat = await fs.stat(path.join(dir, entry.name));
				return {
					filename: entry.name,
					url: `/previews/${encodeURIComponent(entry.name)}?v=${stat.size}-${Math.floor(stat.mtimeMs)}`,
					sizeBytes: stat.size
				};
			})
		);
		const files: PreviewFileInfo[] = [];
		for (const res of settled) {
			if (res.status === 'fulfilled') files.push(res.value);
		}
		files.sort((a, b) => a.filename.localeCompare(b.filename));
		const sig = files.map((f) => f.url).join('|');
		let hash = 2166136261;
		for (let i = 0; i < sig.length; i++) {
			hash ^= sig.charCodeAt(i);
			hash = Math.imul(hash, 16777619);
		}
		const etag = `"pv-${files.length}-${(hash >>> 0).toString(16)}"`;
		dirCache = { dir, mtimeMs: dirStat.mtimeMs, atMs: now, etag, files };
		if (etagMatches(inm, etag)) {
			return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'no-cache' } });
		}
		return json({ files }, { headers: { ETag: etag, 'Cache-Control': 'no-cache' } });
	} catch {
		dirCache = null;
		return json({ files: [] }, { headers: { 'Cache-Control': 'no-cache' } });
	}
};
