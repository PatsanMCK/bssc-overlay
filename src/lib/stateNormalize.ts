import { VALID_CORNER_POSITIONS, normalizeCornerLayouts } from './cornerLayout';
import { cloneQualifiersMaps, createDefaultState } from './defaultState';
import { SPOTIFY_OVERLAY_SCENES } from './spotify';
import type { OverlayState, SceneId } from './types';

const VALID_SCENES = new Set<SceneId>([
	'waiting',
	'picksbans',
	'preview',
	'gameplay',
	'mapend',
	'matchend',
	'casters'
]);

const BASE_TEMPLATE = createDefaultState();

function normalizePlayerSlot(
	raw: Partial<OverlayState['p1']> | undefined,
	basePlayer: OverlayState['p1']
): OverlayState['p1'] {
	const replaysMax =
		typeof raw?.replaysMax === 'number' && Number.isFinite(raw.replaysMax)
			? Math.max(1, Math.floor(raw.replaysMax))
			: basePlayer.replaysMax;
	const rawRemaining =
		typeof raw?.replaysRemaining === 'number' && Number.isFinite(raw.replaysRemaining)
			? Math.max(0, Math.floor(raw.replaysRemaining))
			: basePlayer.replaysRemaining;
	return {
		...basePlayer,
		...(raw ?? {}),
		replaysMax,
		replaysRemaining: Math.min(rawRemaining, replaysMax)
	};
}

export function normalizeState(parsed: Partial<OverlayState>): OverlayState {
	const base = BASE_TEMPLATE;
	const maps = Array.isArray(parsed.maps)
		? parsed.maps
				.filter((m): m is OverlayState['maps'][number] => Boolean(m && typeof m === 'object'))
				.map((m) => ({
					...m,
					modifiers: Array.isArray(m.modifiers) ? [...m.modifiers] : []
				}))
		: cloneQualifiersMaps();

	const baseResult = base.mapEnd.currentResult;
	const rawResult = parsed.mapEnd?.currentResult;
	const validScene: SceneId =
		parsed.scene && VALID_SCENES.has(parsed.scene) ? parsed.scene : base.scene;
	const bestOf =
		typeof parsed.bestOf === 'number' && Number.isFinite(parsed.bestOf) && parsed.bestOf >= 1
			? Math.floor(parsed.bestOf)
			: base.bestOf;

	const rawSpotifyPos = parsed.spotify?.cornerPosition;
	const spotifyFallbackPos =
		rawSpotifyPos && VALID_CORNER_POSITIONS.includes(rawSpotifyPos)
			? rawSpotifyPos
			: base.spotify.cornerPosition;

	return {
		...base,
		...parsed,
		scene: validScene,
		bestOf,
		p1: normalizePlayerSlot(parsed.p1, base.p1),
		p2: normalizePlayerSlot(parsed.p2, base.p2),
		lastReplayCallEvent: parsed.lastReplayCallEvent ?? base.lastReplayCallEvent,
		breakTimeout: {
			...base.breakTimeout,
			...(parsed.breakTimeout ?? {})
		},
		maps,
		waiting: {
			...base.waiting,
			...(parsed.waiting ?? {}),
			countdown: {
				...base.waiting.countdown,
				...(parsed.waiting?.countdown ?? {})
			}
		},
		preview: {
			...base.preview,
			...(parsed.preview ?? {})
		},
		mapEnd: {
			currentResult: rawResult
				? {
						...baseResult,
						...rawResult,
						modifiers: Array.isArray(rawResult.modifiers) ? [...rawResult.modifiers] : [],
						p1: { ...baseResult.p1, ...(rawResult.p1 ?? {}) },
						p2: { ...baseResult.p2, ...(rawResult.p2 ?? {}) }
					}
				: {
						...baseResult,
						modifiers: [],
						p1: { ...baseResult.p1 },
						p2: { ...baseResult.p2 }
					},
			history: Array.isArray(parsed.mapEnd?.history)
				? parsed.mapEnd.history
						.filter((h): h is OverlayState['mapEnd']['currentResult'] =>
							Boolean(h && typeof h === 'object')
						)
						.map((h) => ({
							...baseResult,
							...h,
							modifiers: Array.isArray(h.modifiers) ? [...h.modifiers] : [],
							p1: { ...baseResult.p1, ...(h.p1 ?? {}) },
							p2: { ...baseResult.p2, ...(h.p2 ?? {}) }
						}))
				: []
		},
		beatkhana: {
			...base.beatkhana,
			...(parsed.beatkhana ?? {})
		},
		gameplay: {
			...base.gameplay,
			...(parsed.gameplay ?? {}),
			replay: {
				...base.gameplay.replay,
				...(parsed.gameplay?.replay ?? {})
			},
			p1Telemetry: {
				...base.gameplay.p1Telemetry,
				...(parsed.gameplay?.p1Telemetry ?? {})
			},
			p2Telemetry: {
				...base.gameplay.p2Telemetry,
				...(parsed.gameplay?.p2Telemetry ?? {})
			}
		},
		draftFlow:
			parsed.draftFlow && Array.isArray(parsed.draftFlow.steps)
				? {
						...base.draftFlow,
						...parsed.draftFlow,
						steps: parsed.draftFlow.steps.map((s) => ({ ...s })),
						history: Array.isArray(parsed.draftFlow.history) ? [...parsed.draftFlow.history] : []
					}
				: {
						...base.draftFlow,
						steps: base.draftFlow.steps.map((s) => ({ ...s })),
						history: []
					},
		casters: {
			...base.casters,
			...(parsed.casters ?? {}),
			cornerScenes: Array.isArray(parsed.casters?.cornerScenes)
				? [...parsed.casters.cornerScenes]
				: [...base.casters.cornerScenes],
			excludedUserIds: Array.isArray(parsed.casters?.excludedUserIds)
				? [...parsed.casters.excludedUserIds]
				: [...base.casters.excludedUserIds]
		},
		spotify: {
			...base.spotify,
			...(parsed.spotify ?? {}),
			cornerPosition: spotifyFallbackPos,
			cornerLayouts: normalizeCornerLayouts(
				parsed.spotify?.cornerLayouts,
				SPOTIFY_OVERLAY_SCENES,
				spotifyFallbackPos,
				128
			),
			cornerScenes: Array.isArray(parsed.spotify?.cornerScenes)
				? [...parsed.spotify.cornerScenes]
				: [...base.spotify.cornerScenes],
			showAlbumArt:
				typeof parsed.spotify?.showAlbumArt === 'boolean'
					? parsed.spotify.showAlbumArt
					: base.spotify.showAlbumArt,
			autoPauseOnInactiveScene:
				typeof parsed.spotify?.autoPauseOnInactiveScene === 'boolean'
					? parsed.spotify.autoPauseOnInactiveScene
					: base.spotify.autoPauseOnInactiveScene,
			autoResumeOnActiveScene:
				typeof parsed.spotify?.autoResumeOnActiveScene === 'boolean'
					? parsed.spotify.autoResumeOnActiveScene
					: base.spotify.autoResumeOnActiveScene
		}
	};
}

export function stripSecrets(next: OverlayState): OverlayState {
	return {
		...next,
		beatkhana: {
			...next.beatkhana,
			hasAuthToken:
				next.beatkhana.hasAuthToken === false
					? false
					: Boolean(next.beatkhana.authToken || next.beatkhana.hasAuthToken),
			hasClientSecret:
				next.beatkhana.hasClientSecret === false
					? false
					: Boolean(next.beatkhana.oauthClientSecret || next.beatkhana.hasClientSecret),
			authToken: '',
			refreshToken: '',
			oauthClientSecret: ''
		}
	};
}
