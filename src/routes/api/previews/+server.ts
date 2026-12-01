import { json } from '@sveltejs/kit';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PREVIEW_VIDEO_EXTENSIONS } from '$lib/previewMedia';
import { resolveProjectPath } from '$lib/server/security';
import type { PreviewFileInfo } from '$lib/types';

let dirCache: { dir: string; mtimeMs: number; atMs: number; files: PreviewFileInfo[] } | null = null;
const DIR_CACHE_TTL_MS = 2000;

export async function GET() {
	const dir = resolveProjectPath('static', 'previews');
	const now = Date.now();

	try {
		const dirStat = await fs.stat(dir);
		if (
			dirCache &&
			dirCache.dir === dir &&
			dirCache.mtimeMs === dirStat.mtimeMs &&
			now - dirCache.atMs < DIR_CACHE_TTL_MS
		) {
			return json({ files: dirCache.files }, { headers: { 'Cache-Control': 'no-cache' } });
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
		dirCache = { dir, mtimeMs: dirStat.mtimeMs, atMs: now, files };
		return json({ files }, { headers: { 'Cache-Control': 'no-cache' } });
	} catch {
		dirCache = null;
		return json({ files: [] }, { headers: { 'Cache-Control': 'no-cache' } });
	}
}
