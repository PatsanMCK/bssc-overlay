export type LightshowDifficulty = 'Easy' | 'Normal' | 'Hard' | 'Expert' | 'ExpertPlus';

export type LightshowPlaybackMode = 'order' | 'random';

export type LightshowPlaylistSource = 'custom' | 'pool' | 'both';

export interface LightshowMapEntry {
	reference: string;
	key: string;
	hash: string;
	name: string;
	artist: string;
	mapper: string;
	coverUrl: string;
	characteristic: string;
	difficulty: LightshowDifficulty;
	durationSeconds: number;
}

export interface LightshowNowPlaying extends LightshowMapEntry {
	currentSeconds: number;
	progressPercent: number;
}

export interface WaitingLightshowConfig {
	source: LightshowPlaylistSource;
	customMaps: LightshowMapEntry[];
	playbackMode: LightshowPlaybackMode;
	loop: boolean;
	masterVolume: number;
	useMapEnvironment: boolean;
	reloadNonce: number;
	updatedAtMs: number;
}
