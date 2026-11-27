import { error } from '@sveltejs/kit';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { resolveProjectPath } from '$lib/server/security';
import type { RequestHandler } from './$types';

const MIME_BY_EXT: Record<string, string> = {
	'.mp4': 'video/mp4',
	'.webm': 'video/webm',
	'.mov': 'video/quicktime'
};

function toWebReadable(stream: fs.ReadStream): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			stream.on('data', (chunk) => {
				try {
					controller.enqueue(
						typeof chunk === 'string'
							? new TextEncoder().encode(chunk)
							: new Uint8Array(chunk)
					);
				} catch {
					stream.destroy();
				}
			});
			stream.on('end', () => {
				try {
					controller.close();
				} catch {
					// Already closed
				}
			});
			stream.on('error', (err) => {
				try {
					controller.error(err);
				} catch {
					// Already errored/closed
				}
			});
		},
		cancel() {
			stream.destroy();
		}
	});
}

export const GET: RequestHandler = async ({ params, request }) => {
	const rawName = params.filename ?? '';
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

	const total = stat.size;
	const rangeHeader = request.headers.get('range');

	if (rangeHeader) {
		const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
		if (match && (match[1] || match[2])) {
			let start: number;
			let end: number;
			if (!match[1] && match[2]) {
				// Suffix byte-range request: bytes=-N (last N bytes, e.g. trailing MP4 moov atom)
				const suffixLen = parseInt(match[2], 10);
				if (!Number.isFinite(suffixLen) || suffixLen <= 0 || total === 0) {
					return new Response(null, {
						status: 416,
						headers: { 'Content-Range': `bytes */${total}` }
					});
				}
				start = Math.max(0, total - suffixLen);
				end = total - 1;
			} else {
				start = match[1] ? parseInt(match[1], 10) : 0;
				end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
			}

			if (start >= total || start > end || start < 0) {
				return new Response(null, {
					status: 416,
					headers: { 'Content-Range': `bytes */${total}` }
				});
			}
			const chunkSize = end - start + 1;
			const stream = fs.createReadStream(filePath, { start, end });
			return new Response(toWebReadable(stream), {
				status: 206,
				headers: {
					'Content-Type': contentType,
					'Content-Range': `bytes ${start}-${end}/${total}`,
					'Accept-Ranges': 'bytes',
					'Content-Length': String(chunkSize),
					'Cache-Control': 'no-cache'
				}
			});
		}
	}

	const stream = fs.createReadStream(filePath);
	return new Response(toWebReadable(stream), {
		status: 200,
		headers: {
			'Content-Type': contentType,
			'Accept-Ranges': 'bytes',
			'Content-Length': String(total),
			'Cache-Control': 'no-cache'
		}
	});
};
