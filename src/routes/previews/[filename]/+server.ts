import { error } from '@sveltejs/kit';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { PREVIEW_MIME_TYPES, parseByteRange } from '$lib/previewMedia';
import { resolveProjectPath } from '$lib/server/security';
import { etagMatches } from '$lib/shared/runtimeHelpers.mjs';
import type { RequestHandler } from './$types';

const CACHE_CONTROL = 'public, max-age=86400, stale-while-revalidate=3600';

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

let cachedRealDir: { dir: string; realDir: string; atMs: number } | null = null;
const assetStatCache = new Map<string, { filePath: string; stat: fs.Stats; etag: string; lastModified: string; atMs: number }>();
const ASSET_CACHE_TTL_MS = 1500;

async function getRealPreviewsDir(previewsDir: string): Promise<string> {
	const now = Date.now();
	if (cachedRealDir && cachedRealDir.dir === previewsDir && now - cachedRealDir.atMs < 5000) {
		return cachedRealDir.realDir;
	}
	const realDir = await fsp.realpath(previewsDir);
	cachedRealDir = { dir: previewsDir, realDir, atMs: now };
	return realDir;
}

async function resolvePreviewAsset(rawName: string): Promise<{
	cacheKey: string;
	filePath: string;
	contentType: string;
	stat: fs.Stats;
	etag: string;
	lastModified: string;
}> {
	if (/[\x00-\x1f\x7f]/.test(rawName)) {
		throw error(400, 'Invalid filename');
	}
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
	if (!contentType) throw error(404, 'Unsupported preview file');

	const previewsDir = resolveProjectPath('static', 'previews');
	const candidatePath = path.resolve(previewsDir, safeName);
	if (!candidatePath.startsWith(previewsDir + path.sep)) throw error(400, 'Invalid filename');

	const now = Date.now();
	const cached = assetStatCache.get(candidatePath);
	if (cached && now - cached.atMs < ASSET_CACHE_TTL_MS) {
		return {
			cacheKey: candidatePath,
			filePath: cached.filePath,
			contentType,
			stat: cached.stat,
			etag: cached.etag,
			lastModified: cached.lastModified
		};
	}

	let realPath: string;
	let stat: fs.Stats;
	try {
		const [realDir, resolvedFile] = await Promise.all([
			getRealPreviewsDir(previewsDir),
			fsp.realpath(candidatePath)
		]);
		if (!resolvedFile.startsWith(realDir + path.sep)) throw error(403, 'Forbidden preview path');
		realPath = resolvedFile;
		stat = await fsp.stat(realPath);
		if (!stat.isFile()) throw error(404, 'Not found');
	} catch (err) {
		assetStatCache.delete(candidatePath);
		if (err && typeof err === 'object' && 'status' in err) throw err;
		throw error(404, 'Preview video not found');
	}

	const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
	const lastModified = stat.mtime.toUTCString();
	if (assetStatCache.size >= 128) assetStatCache.clear();
	assetStatCache.set(candidatePath, { filePath: realPath, stat, etag, lastModified, atMs: now });
	return { cacheKey: candidatePath, filePath: realPath, contentType, stat, etag, lastModified };
}

function openStreamGuarded(
	filePath: string,
	cacheKey: string,
	signal: AbortSignal,
	opts?: { start: number; end: number }
): ReadableStream<Uint8Array> | null {
	if (signal.aborted) return null;
	const stream = fs.createReadStream(filePath, opts);
	const onAbort = () => stream.destroy();
	signal.addEventListener('abort', onAbort, { once: true });
	stream.once('error', () => {
		assetStatCache.delete(cacheKey);
	});
	stream.once('close', () => signal.removeEventListener('abort', onAbort));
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
			'X-Content-Type-Options': 'nosniff',
			'Accept-Ranges': 'bytes',
			'Content-Length': String(stat.size),
			ETag: etag,
			'Last-Modified': lastModified,
			'Cache-Control': CACHE_CONTROL
		}
	});
};

export const GET: RequestHandler = async ({ params, request }) => {
	const { cacheKey, filePath, contentType, stat, etag, lastModified } = await resolvePreviewAsset(
		params.filename ?? ''
	);

	if (isNotModified(request, etag, stat.mtimeMs)) {
		return new Response(null, {
			status: 304,
			headers: {
				ETag: etag,
				'Last-Modified': lastModified,
				'Cache-Control': CACHE_CONTROL,
				'X-Content-Type-Options': 'nosniff'
			}
		});
	}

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
		const body = openStreamGuarded(filePath, cacheKey, request.signal, { start, end });
		if (!body) return new Response(null, { status: 499 });
		return new Response(body, {
			status: 206,
			headers: {
				'Content-Type': contentType,
				'X-Content-Type-Options': 'nosniff',
				'Content-Range': `bytes ${start}-${end}/${total}`,
				'Accept-Ranges': 'bytes',
				'Content-Length': String(chunkSize),
				ETag: etag,
				'Last-Modified': lastModified,
				'Cache-Control': CACHE_CONTROL
			}
		});
	}

	const body = openStreamGuarded(filePath, cacheKey, request.signal);
	if (!body) return new Response(null, { status: 499 });
	return new Response(body, {
		status: 200,
		headers: {
			'Content-Type': contentType,
			'X-Content-Type-Options': 'nosniff',
			'Accept-Ranges': 'bytes',
			'Content-Length': String(total),
			ETag: etag,
			'Last-Modified': lastModified,
			'Cache-Control': CACHE_CONTROL
		}
	});
};
