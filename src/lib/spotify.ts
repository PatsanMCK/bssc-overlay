import {
	createDefaultCornerLayoutsForScenes,
	getDefaultCornerLayoutForScene,
	resolveCornerLayoutForScene
} from './cornerLayout';
import { sanitizeMediaUrl } from './mediaUrl';
import type {
	CornerPosition,
	CornerSceneLayout,
	SceneId,
	SpotifyNowPlayingLive,
	SpotifyOverlaySettings,
	SpotifyTrackInfo
} from './types';

export const SPOTIFY_OVERLAY_SCENES: SceneId[] = [
	'waiting',
	'picksbans',
	'preview',
	'gameplay',
	'mapend',
	'matchend',
	'casters'
];

export function getDefaultSpotifyCornerLayout(
	scene: SceneId,
	position: CornerPosition = 'bottom-right'
): CornerSceneLayout {
	return getDefaultCornerLayoutForScene(scene, position, 128);
}

export function createDefaultSpotifyCornerLayouts(
	position: CornerPosition = 'bottom-right'
): Partial<Record<SceneId, CornerSceneLayout>> {
	return createDefaultCornerLayoutsForScenes(SPOTIFY_OVERLAY_SCENES, position, 128);
}

export function resolveSpotifyCornerLayout(
	settings: SpotifyOverlaySettings,
	scene: SceneId
): CornerSceneLayout {
	return resolveCornerLayoutForScene(settings, scene, 'bottom-right', 128);
}

export function createEmptySpotifyLive(): SpotifyNowPlayingLive {
	return {
		configured: false,
		connected: false,
		enabled: false,
		status: 'disabled',
		error: null,
		accountName: null,
		autoPaused: false,
		track: null,
		fetchedAtMs: 0,
		updatedAtMs: 0
	};
}

export const SAMPLE_SPOTIFY_TRACK: SpotifyTrackInfo = {
	id: 'sample-track',
	title: 'GHOST',
	artists: 'Camellia',
	album: 'CYBER INDUCTANCE',
	albumArtUrl: '',
	durationMs: 222000,
	progressMs: 84000,
	isPlaying: true,
	url: ''
};

const coverColorCache = new Map<string, string>();
const inFlightCoverColor = new Map<string, Promise<string | null>>();
const COVER_LOAD_TIMEOUT_MS = 8000;
let accentCanvas: HTMLCanvasElement | null = null;
let accentCtx: CanvasRenderingContext2D | null = null;

function getAccentCanvasContext(): CanvasRenderingContext2D | null {
	if (typeof document === 'undefined') return null;
	if (!accentCanvas) {
		accentCanvas = document.createElement('canvas');
		accentCanvas.width = 24;
		accentCanvas.height = 24;
		accentCtx = accentCanvas.getContext('2d', { willReadFrequently: true });
	}
	return accentCtx;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
	const rn = r / 255;
	const gn = g / 255;
	const bn = b / 255;
	const max = Math.max(rn, gn, bn);
	const min = Math.min(rn, gn, bn);
	const l = (max + min) / 2;
	if (max === min) return [0, 0, l];
	const d = max - min;
	const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
	let h = 0;
	if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
	else if (max === gn) h = (bn - rn) / d + 2;
	else h = (rn - gn) / d + 4;
	return [h * 60, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
	const hn = ((h % 360) + 360) % 360;
	const c = (1 - Math.abs(2 * l - 1)) * s;
	const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
	const m = l - c / 2;
	let rn = 0;
	let gn = 0;
	let bn = 0;
	if (hn < 60) {
		rn = c;
		gn = x;
	} else if (hn < 120) {
		rn = x;
		gn = c;
	} else if (hn < 180) {
		gn = c;
		bn = x;
	} else if (hn < 240) {
		gn = x;
		bn = c;
	} else if (hn < 300) {
		rn = x;
		bn = c;
	} else {
		rn = c;
		bn = x;
	}
	const toHex = (v: number) =>
		Math.max(0, Math.min(255, Math.round((v + m) * 255)))
			.toString(16)
			.padStart(2, '0');
	return `#${toHex(rn)}${toHex(gn)}${toHex(bn)}`;
}

/**
 * Extracts a vivid, high-contrast dominant accent hex color from a cover image URL.
 * Runs only in the browser with CORS enabled; returns null on SSR or CORS failure.
 */
export async function extractCoverAccentColor(url: string): Promise<string | null> {
	if (typeof window === 'undefined' || !url) return null;
	const safeUrl = sanitizeMediaUrl(url, '');
	if (!safeUrl) return null;
	if (coverColorCache.has(safeUrl)) return coverColorCache.get(safeUrl) ?? null;

	const existing = inFlightCoverColor.get(safeUrl);
	if (existing) return existing;

	const promise = new Promise<string | null>((resolve) => {
		const img = new Image();
		img.crossOrigin = 'anonymous';
		img.decoding = 'async';

		let settled = false;
		const finish = (value: string | null) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			img.onload = null;
			img.onerror = null;
			resolve(value);
		};

		const timer = setTimeout(() => {
			img.src = '';
			finish(null);
		}, COVER_LOAD_TIMEOUT_MS);

		img.onload = () => {
			try {
				const size = 24;
				const ctx = getAccentCanvasContext();
				if (!ctx) {
					finish(null);
					return;
				}
				ctx.clearRect(0, 0, size, size);
				ctx.drawImage(img, 0, 0, size, size);
				const data = ctx.getImageData(0, 0, size, size).data;

				const buckets = Array.from({ length: 12 }, () => ({
					weight: 0,
					r: 0,
					g: 0,
					b: 0
				}));

				for (let i = 0; i < data.length; i += 4) {
					const a = data[i + 3];
					if (a < 180) continue;
					const r = data[i];
					const g = data[i + 1];
					const b = data[i + 2];
					const [h, s, l] = rgbToHsl(r, g, b);
					if (s < 0.16 || l < 0.08 || l > 0.94) continue;

					const weight = (s * s + 0.15) * (1 - Math.abs(l - 0.5) * 1.1);
					if (weight <= 0) continue;
					const bucketIdx = Math.floor(h / 30) % 12;
					const bucket = buckets[bucketIdx];
					bucket.weight += weight;
					bucket.r += r * weight;
					bucket.g += g * weight;
					bucket.b += b * weight;
				}

				let best = buckets[0];
				for (const b of buckets) {
					if (b.weight > best.weight) best = b;
				}

				if (best.weight <= 0.5) {
					finish('#ffffff');
					return;
				}

				const [h, s, l] = rgbToHsl(
					best.r / best.weight,
					best.g / best.weight,
					best.b / best.weight
				);
				const tunedS = Math.min(0.9, Math.max(0.45, s));
				const tunedL = Math.min(0.72, Math.max(0.5, l));
				finish(hslToHex(h, tunedS, tunedL));
			} catch {
				finish(null);
			}
		};

		img.onerror = () => finish(null);
		img.src = safeUrl;
	});

	inFlightCoverColor.set(safeUrl, promise);
	try {
		const resolved = await promise;
		if (resolved !== null) {
			if (coverColorCache.size >= 64) {
				const oldest = coverColorCache.keys().next().value;
				if (oldest) coverColorCache.delete(oldest);
			}
			coverColorCache.set(safeUrl, resolved);
		}
		return resolved;
	} finally {
		if (inFlightCoverColor.get(safeUrl) === promise) {
			inFlightCoverColor.delete(safeUrl);
		}
	}
}
