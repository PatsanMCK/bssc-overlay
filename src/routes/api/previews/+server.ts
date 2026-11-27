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
		for (const entry of entries) {
			if (!entry.isFile()) continue;
			const ext = path.extname(entry.name).toLowerCase();
			if (!VIDEO_EXTS.has(ext)) continue;
			const stat = await fs.stat(path.join(dir, entry.name));
			files.push({
				filename: entry.name,
				url: `/previews/${encodeURIComponent(entry.name)}`,
				sizeBytes: stat.size
			});
		}
		files.sort((a, b) => a.filename.localeCompare(b.filename));
	} catch {
		// Directory missing or empty — return empty list cleanly
	}

	return json({ files });
}
