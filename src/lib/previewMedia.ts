import type { OverlayState, PreviewFileInfo } from './types';

export const OPEN_ENDED_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB per open-ended Range response

export type ParsedByteRange =
	| { kind: 'none' }
	| { kind: 'unsatisfiable' }
	| { kind: 'range'; start: number; end: number };

/**
 * Parse an HTTP Range header for video streaming.
 * - Suffix ranges (`bytes=-N`) return the last N bytes (used for trailing MP4 moov atoms).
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

	if (total <= 0) return { kind: 'unsatisfiable' };

	let start: number;
	let end: number;

	if (!match[1] && match[2]) {
		const suffixLen = parseInt(match[2], 10);
		if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
			return { kind: 'unsatisfiable' };
		}
		start = Math.max(0, total - suffixLen);
		end = total - 1;
	} else {
		start = parseInt(match[1], 10);
		if (!Number.isFinite(start) || start < 0 || start >= total) {
			return { kind: 'unsatisfiable' };
		}
		if (match[2]) {
			const requestedEnd = parseInt(match[2], 10);
			if (!Number.isFinite(requestedEnd)) return { kind: 'unsatisfiable' };
			end = Math.min(requestedEnd, total - 1);
		} else {
			const cap = Math.max(1, Math.floor(maxOpenEndedChunk));
			end = Math.min(total - 1, start + cap - 1);
		}
	}

	if (start > end) return { kind: 'unsatisfiable' };
	return { kind: 'range', start, end };
}

/**
 * Resolve which local preview video matches the currently selected preview/active map.
 */
export function resolvePreviewFile(
	overlay: Pick<OverlayState, 'maps' | 'activeMapId' | 'preview'>,
	availableFiles: PreviewFileInfo[]
): PreviewFileInfo | null {
	if (overlay.preview.forceBlack) return null;
	if (availableFiles.length === 0) return null;

	if (overlay.preview.manualFile) {
		const exact = availableFiles.find((f) => f.filename === overlay.preview.manualFile);
		if (exact) return exact;
	}

	const selectedMap =
		overlay.maps.find((m) => m.id === overlay.preview.mapId) ??
		overlay.maps.find((m) => m.id === overlay.activeMapId) ??
		overlay.maps[0] ??
		null;

	if (selectedMap) {
		if (selectedMap.previewFile) {
			const assigned = availableFiles.find((f) => f.filename === selectedMap.previewFile);
			if (assigned) return assigned;
		}
		const candidates = [
			selectedMap.key.trim().toLowerCase(),
			selectedMap.hash.trim().toLowerCase(),
			selectedMap.songName.trim().toLowerCase()
		].filter((c) => c.length > 0 && c !== '—');
		const matched = availableFiles.find((f) => {
			const stem = f.filename.replace(/\.[^.]+$/, '').toLowerCase();
			return candidates.includes(stem);
		});
		if (matched) return matched;
	}

	return null;
}
