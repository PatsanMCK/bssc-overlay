import { VALID_CORNER_POSITIONS } from './casters';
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
	const isTop = position.startsWith('top-');
	const isCenter = position.endsWith('-center');
	const offsetX = isCenter ? 0 : 28;
	let offsetY = 24;

	if (isTop) {
		offsetY =
			scene === 'picksbans' ||
			scene === 'gameplay' ||
			scene === 'mapend' ||
			scene === 'matchend'
				? 142
				: scene === 'casters'
					? 128
					: 24;
	} else {
		if (scene === 'picksbans') offsetY = 80;
		else if (scene === 'gameplay') offsetY = 58;
		else if (scene === 'waiting') offsetY = 84;
		else offsetY = 24;
	}

	return { position, offsetX, offsetY };
}

export function createDefaultSpotifyCornerLayouts(
	position: CornerPosition = 'bottom-right'
): Partial<Record<SceneId, CornerSceneLayout>> {
	const layouts: Partial<Record<SceneId, CornerSceneLayout>> = {};
	for (const sc of SPOTIFY_OVERLAY_SCENES) {
		layouts[sc] = getDefaultSpotifyCornerLayout(sc, position);
	}
	return layouts;
}

export function resolveSpotifyCornerLayout(
	settings: SpotifyOverlaySettings,
	scene: SceneId
): CornerSceneLayout {
	const fallbackPos = VALID_CORNER_POSITIONS.includes(settings.cornerPosition)
		? settings.cornerPosition
		: 'bottom-right';
	const fallback = getDefaultSpotifyCornerLayout(scene, fallbackPos);
	const raw = settings.cornerLayouts?.[scene];
	if (raw && VALID_CORNER_POSITIONS.includes(raw.position)) {
		return {
			position: raw.position,
			offsetX: Number.isFinite(raw.offsetX) ? Math.round(raw.offsetX) : fallback.offsetX,
			offsetY: Number.isFinite(raw.offsetY) ? Math.round(raw.offsetY) : fallback.offsetY
		};
	}
	return fallback;
}

export function createEmptySpotifyLive(): SpotifyNowPlayingLive {
	return {
		configured: false,
		connected: false,
		enabled: false,
		status: 'disabled',
		error: null,
		accountName: null,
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
