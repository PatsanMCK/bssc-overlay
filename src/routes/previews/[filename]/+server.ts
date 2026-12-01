import { error } from '@sveltejs/kit';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { PREVIEW_MIME_TYPES, parseByteRange } from '$lib/previewMedia';
import { resolveProjectPath } from '$lib/server/security';
import type { RequestHandler } from './$types';

const CACHE_CONTROL = 'public, max-age=86400, stale-while-revalidate=3600';

function etagMatches(header: string | null, etag: string): boolean {
	if (!header) return false;
	const trimmed = header.trim();
	if (trimmed === '*') return true;
	const stripWeak = (v: string) => v.trim().replace(/^W\//i, '');
	const target = stripWeak(etag);
	return trimmed.split(',').some((part) => stripWeak(part) === target);
}

function isNotModified(request: Request, etag: string, mtimeMs: number): boolean {
	const inm = request.headers.get('if-none-match');
	if (inm) return etagMatches(inm, etag);
	const ims = request.headers.get('if-modified-since');
	if (ims) {
		const imsMs = Date.parse(ims);
		if (Number.isFinite(imsMs) && Math.floor(mtimeMs / 1000) * 1000 <= imsMs) {
			return true;
		}
	}
	return false;
}

function ifRangeSatisfied(request: Request, etag: string, lastModified: string): boolean {
	const ifRange = request.headers.get('if-range')?.trim();
	if (!ifRange) return true;
	// RFC 9110: strong ETag comparison (reject weak W/ tags for If-Range) or exact Last-Modified match
	if (ifRange.startsWith('"') || ifRange.startsWith('W/')) {
		return ifRange === etag;
	}
	return ifRange === lastModified;
}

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
		rawName.includes('\\')
	) {
		throw error(400, 'Invalid filename');
	}

	const ext = path.extname(safeName).toLowerCase();
	const contentType = PREVIEW_MIME_TYPES[ext];
	if (!contentType) {
		throw error(404, 'Unsupported preview file');
	}

	const previewsDir = resolveProjectPath('static', 'previews');
	const candidatePath = path.resolve(previewsDir, safeName);
	if (!candidatePath.startsWith(previewsDir + path.sep)) {
		throw error(400, 'Invalid filename');
	}

	let realPath: string;
	let stat: fs.Stats;
	try {
		const [realDir, resolvedFile] = await Promise.all([
			fsp.realpath(previewsDir),
			fsp.realpath(candidatePath)
		]);
		if (!resolvedFile.startsWith(realDir + path.sep)) {
			throw error(403, 'Forbidden preview path');
		}
		realPath = resolvedFile;
		stat = await fsp.stat(realPath);
		if (!stat.isFile()) throw error(404, 'Not found');
	} catch (err) {
		if (err && typeof err === 'object' && 'status' in err) throw err;
		throw error(404, 'Preview video not found');
	}

	const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
	const lastModified = stat.mtime.toUTCString();
	return { filePath: realPath, contentType, stat, etag, lastModified };
}

function openStreamGuarded(
	filePath: string,
	signal: AbortSignal,
	opts?: { start: number; end: number }
): ReadableStream<Uint8Array> | null {
	if (signal.aborted) return null;
	const stream = fs.createReadStream(filePath, opts);
	signal.addEventListener('abort', () => stream.destroy(), { once: true });
	return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
}

export const HEAD: RequestHandler = async ({ params, request }) => {
	const { contentType, stat, etag, lastModified } = await resolvePreviewAsset(
		params.filename ?? ''
	);
	if (isNotModified(request, etag, stat.mtimeMs)) {
		return new Response(null, {
			status: 304,
			headers: { ETag: etag, 'Last-Modified': lastModified, 'Cache-Control': CACHE_CONTROL }
		});
	}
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
	const rangeHeader = ifRangeSatisfied(request, etag, lastModified)
		? request.headers.get('range')
		: null;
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
		const body = openStreamGuarded(filePath, request.signal, { start, end });
		if (!body) return new Response(null, { status: 499 });
		return new Response(body, {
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

	if (isNotModified(request, etag, stat.mtimeMs)) {
		return new Response(null, {
			status: 304,
			headers: {
				ETag: etag,
				'Last-Modified': lastModified,
				'Cache-Control': CACHE_CONTROL
			}
		});
	}

	const body = openStreamGuarded(filePath, request.signal);
	if (!body) return new Response(null, { status: 499 });
	return new Response(body, {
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
