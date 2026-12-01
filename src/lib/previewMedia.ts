import type { OverlayState, PreviewFileInfo } from './types';

export const OPEN_ENDED_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB per open-ended Range response

export const PREVIEW_MIME_TYPES: Record<string, string> = {
	'.mp4': 'video/mp4',
	'.webm': 'video/webm',
	'.mov': 'video/quicktime'
};

export const PREVIEW_VIDEO_EXTENSIONS = new Set(Object.keys(PREVIEW_MIME_TYPES));

export type ParsedByteRange =
	| { kind: 'none' }
	| { kind: 'unsatisfiable' }
	| { kind: 'range'; start: number; end: number };

/**
 * Parse an HTTP Range header for video streaming.
 * - Suffix ranges (`bytes=-N`) return up to the last `min(N, total, cap)` bytes (trailing MP4 moov atoms).
 * - Closed ranges (`bytes=S-E`) honor the exact requested end (clamped to total - 1).
 * - Open-ended ranges (`bytes=S-`) cap each 206 response to `maxOpenEndedChunk` bytes
 *   so browsers/CDNs do not stall trying to pull an entire 100 MB file on the initial probe.
 */
export function parseByteRange(
	rangeHeader: string | null,
	total: number,
	maxOpenEndedChunk = OPEN_ENDED_CHUNK_BYTES
): ParsedByteRange {
	if (!rangeHeader) return { kind: 'none' };
	const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i);
	if (!match || (!match[1] && !match[2])) return { kind: 'none' };

	if (!Number.isFinite(total) || total <= 0) return { kind: 'unsatisfiable' };
	const safeTotal = Math.floor(total);
	const cap =
		Number.isFinite(maxOpenEndedChunk) && maxOpenEndedChunk >= 1
			? Math.floor(maxOpenEndedChunk)
			: OPEN_ENDED_CHUNK_BYTES;

	let start: number;
	let end: number;

	if (!match[1] && match[2]) {
		const suffixLen = parseInt(match[2], 10);
		if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
			return { kind: 'unsatisfiable' };
		}
		const bounded = Math.min(suffixLen, safeTotal, cap);
		start = safeTotal - bounded;
		end = safeTotal - 1;
	} else {
		start = parseInt(match[1], 10);
		if (!Number.isFinite(start) || start < 0 || start >= safeTotal) {
			return { kind: 'unsatisfiable' };
		}
		if (match[2]) {
			const requestedEnd = parseInt(match[2], 10);
			if (!Number.isFinite(requestedEnd)) return { kind: 'unsatisfiable' };
			end = Math.min(requestedEnd, safeTotal - 1);
		} else {
			end = Math.min(safeTotal - 1, start + cap - 1);
		}
	}

	if (start > end) return { kind: 'unsatisfiable' };
	return { kind: 'range', start, end };
}

const stemIndexCache = new WeakMap<PreviewFileInfo[], { byName: Map<string, PreviewFileInfo>; byStem: Map<string, PreviewFileInfo> }>();

function getPreviewIndex(files: PreviewFileInfo[]) {
	let idx = stemIndexCache.get(files);
	if (!idx) {
		const byName = new Map<string, PreviewFileInfo>();
		const byStem = new Map<string, PreviewFileInfo>();
		for (const f of files) {
			byName.set(f.filename, f);
			const dot = f.filename.lastIndexOf('.');
			const stem = (dot > 0 ? f.filename.slice(0, dot) : f.filename).toLowerCase();
			if (!byStem.has(stem)) byStem.set(stem, f);
		}
		idx = { byName, byStem };
		stemIndexCache.set(files, idx);
	}
	return idx;
}

/**
 * Resolve which local preview video matches the currently selected preview/active map.
 * Strict precedence: manualFile > map.previewFile > map.key > map.hash > map.songName.
 */
export function resolvePreviewFile(
	overlay: Pick<OverlayState, 'maps' | 'activeMapId' | 'preview'>,
	availableFiles: PreviewFileInfo[]
): PreviewFileInfo | null {
	if (overlay.preview.forceBlack) return null;
	if (!Array.isArray(availableFiles) || availableFiles.length === 0) return null;

	const { byName, byStem } = getPreviewIndex(availableFiles);

	if (overlay.preview.manualFile) {
		const exact = byName.get(overlay.preview.manualFile);
		if (exact) return exact;
	}

	const selectedMap =
		overlay.maps.find((m) => m.id === overlay.preview.mapId) ??
		overlay.maps.find((m) => m.id === overlay.activeMapId) ??
		overlay.maps[0] ??
		null;

	if (selectedMap) {
		if (selectedMap.previewFile) {
			const assigned = byName.get(selectedMap.previewFile);
			if (assigned) return assigned;
		}
		for (const raw of [selectedMap.key, selectedMap.hash, selectedMap.songName]) {
			const cand = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
			if (!cand || cand === '—') continue;
			const hit = byStem.get(cand);
			if (hit) return hit;
		}
	}

	return null;
}
