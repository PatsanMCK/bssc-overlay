import { json } from '@sveltejs/kit';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveProjectPath } from '$lib/server/security';
import type { PreviewFileInfo } from '$lib/types';

const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov']);

export async function GET() {
	const dir = resolveProjectPath('static', 'previews');
	const files: PreviewFileInfo[] = [];

	try {
		const entries = await fs.readdir(dir, { withFileTypes: true });
		const videoEntries = entries.filter(
			(e) => e.isFile() && VIDEO_EXTS.has(path.extname(e.name).toLowerCase())
		);
		const stats = await Promise.all(
			videoEntries.map(async (entry) => {
				const stat = await fs.stat(path.join(dir, entry.name));
				return {
					filename: entry.name,
					url: `/previews/${encodeURIComponent(entry.name)}?v=${stat.size}-${Math.floor(stat.mtimeMs)}`,
					sizeBytes: stat.size
				};
			})
		);
		files.push(...stats);
		files.sort((a, b) => a.filename.localeCompare(b.filename));
	} catch {
		// Directory missing or empty — return empty list cleanly
	}

	return json({ files });
}
