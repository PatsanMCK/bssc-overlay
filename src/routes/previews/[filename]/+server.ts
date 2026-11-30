import { error } from '@sveltejs/kit';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { parseByteRange } from '$lib/previewMedia';
import { resolveProjectPath } from '$lib/server/security';
import type { RequestHandler } from './$types';

const MIME_BY_EXT: Record<string, string> = {
	'.mp4': 'video/mp4',
	'.webm': 'video/webm',
	'.mov': 'video/quicktime'
};

const CACHE_CONTROL = 'public, max-age=86400, stale-while-revalidate=3600';

async function resolvePreviewAsset(rawName: string): Promise<{
	filePath: string;
	contentType: string;
	stat: fs.Stats;
	etag: string;
	lastModified: string;
}> {
	const safeName = path.basename(rawName);
	if (
		!safeName ||
		safeName !== rawName ||
		safeName.startsWith('.') ||
		rawName.includes('/') ||
		rawName.includes('\\') ||
		rawName.includes('..')
	) {
		throw error(400, 'Invalid filename');
	}

	const ext = path.extname(safeName).toLowerCase();
	const contentType = MIME_BY_EXT[ext];
	if (!contentType) {
		throw error(404, 'Unsupported preview file');
	}

	const previewsDir = resolveProjectPath('static', 'previews');
	const filePath = path.resolve(previewsDir, safeName);
	if (!filePath.startsWith(previewsDir + path.sep)) {
		throw error(400, 'Invalid filename');
	}

	let stat: fs.Stats;
	try {
		stat = await fsp.stat(filePath);
		if (!stat.isFile()) throw error(404, 'Not found');
	} catch {
		throw error(404, 'Preview video not found');
	}

	const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
	const lastModified = stat.mtime.toUTCString();
	return { filePath, contentType, stat, etag, lastModified };
}

export const HEAD: RequestHandler = async ({ params }) => {
	const { contentType, stat, etag, lastModified } = await resolvePreviewAsset(
		params.filename ?? ''
	);
	return new Response(null, {
		status: 200,
		headers: {
			'Content-Type': contentType,
			'Accept-Ranges': 'bytes',
			'Content-Length': String(stat.size),
			ETag: etag,
			'Last-Modified': lastModified,
			'Cache-Control': CACHE_CONTROL
		}
	});
};

export const GET: RequestHandler = async ({ params, request }) => {
	const { filePath, contentType, stat, etag, lastModified } = await resolvePreviewAsset(
		params.filename ?? ''
	);

	const total = stat.size;
	const rangeHeader = request.headers.get('range');
	const parsed = parseByteRange(rangeHeader, total);

	if (parsed.kind === 'unsatisfiable') {
		return new Response(null, {
			status: 416,
			headers: { 'Content-Range': `bytes */${total}` }
		});
	}

	if (parsed.kind === 'range') {
		const { start, end } = parsed;
		const chunkSize = end - start + 1;
		const stream = fs.createReadStream(filePath, { start, end });
		request.signal.addEventListener('abort', () => stream.destroy(), { once: true });
		return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
			status: 206,
			headers: {
				'Content-Type': contentType,
				'Content-Range': `bytes ${start}-${end}/${total}`,
				'Accept-Ranges': 'bytes',
				'Content-Length': String(chunkSize),
				ETag: etag,
				'Last-Modified': lastModified,
				'Cache-Control': CACHE_CONTROL
			}
		});
	}

	if (request.headers.get('if-none-match') === etag) {
		return new Response(null, {
			status: 304,
			headers: {
				ETag: etag,
				'Last-Modified': lastModified,
				'Cache-Control': CACHE_CONTROL
			}
		});
	}

	const stream = fs.createReadStream(filePath);
	request.signal.addEventListener('abort', () => stream.destroy(), { once: true });
	return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
		status: 200,
		headers: {
			'Content-Type': contentType,
			'Accept-Ranges': 'bytes',
			'Content-Length': String(total),
			ETag: etag,
			'Last-Modified': lastModified,
			'Cache-Control': CACHE_CONTROL
		}
	});
};
