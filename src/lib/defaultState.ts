import { createDraftFlowFromPreset } from './draftFlows';
import { createDefaultSpotifyCornerLayouts } from './spotify';
import type { OverlayState, PoolMap } from './types';

export const QUALIFIERS_MAPS: PoolMap[] = [
	{
		id: '184BF0037A1BA3665DD5E15CDC6FA31A7486CE85',
		hash: '184BF0037A1BA3665DD5E15CDC6FA31A7486CE85',
		key: '51eb8',
		songName: "DOESN'T MATTER",
		songSubName: '',
		songAuthorName: 'frizk',
		levelAuthorName: 'kibo',
		coverUrl: 'https://cfcdn.beatsaver.com/184bf0037a1ba3665dd5e15cdc6fa31a7486ce85.jpg',
		characteristic: 'Standard',
		difficulty: 'Hard',
		modifiers: [],
		bpm: 120,
		duration: 139,
		njs: 15.5,
		nps: 2.84,
		notes: 384,
		stars: null,
		status: 'available',
		actionedBy: null,
		pickOrder: null,
		protectedBy: null,
		winner: null,
		previewFile: null
	},
	{
		id: '74FDAAD1A40D4EAEC0954F411F633DEF2ADBB555',
		hash: '74FDAAD1A40D4EAEC0954F411F633DEF2ADBB555',
		key: '4dc1c',
		songName: 'Kobayashi Maru (My Very Own)',
		songSubName: '',
		songAuthorName: 'Origami Angel',
		levelAuthorName: 'VoltageO & Tranch',
		coverUrl: 'https://cfcdn.beatsaver.com/74fdaad1a40d4eaec0954f411f633def2adbb555.jpg',
		characteristic: 'Standard',
		difficulty: 'ExpertPlus',
		modifiers: [],
		bpm: 240,
		duration: 151,
		njs: 18,
		nps: 6.87,
		notes: 949,
		stars: 8.46,
		status: 'available',
		actionedBy: null,
		pickOrder: null,
		protectedBy: null,
		winner: null,
		previewFile: null
	},
	{
		id: '984C81AC5D3926B1B841C6C2FBAB6C9D62F0E496',
		hash: '984C81AC5D3926B1B841C6C2FBAB6C9D62F0E496',
		key: '4edb9',
		songName: 'Looping the Rooms',
		songSubName: '(feat. Hatsune Miku)',
		songAuthorName: 'rusino',
		levelAuthorName: 'dexter',
		coverUrl: 'https://cfcdn.beatsaver.com/984c81ac5d3926b1b841c6c2fbab6c9d62f0e496.jpg',
		characteristic: 'Standard',
		difficulty: 'ExpertPlus',
		modifiers: [],
		bpm: 162,
		duration: 134,
		njs: 18,
		nps: 5.63,
		notes: 724,
		stars: null,
		status: 'available',
		actionedBy: null,
		pickOrder: null,
		protectedBy: null,
		winner: null,
		previewFile: null
	},
	{
		id: 'D3BC98FC4DD05A19798B777AC54CA1230C791F3D',
		hash: 'D3BC98FC4DD05A19798B777AC54CA1230C791F3D',
		key: '386bc',
		songName: 'Oborozuki',
		songSubName: '',
		songAuthorName: 'Laur vs i7to',
		levelAuthorName: 'ComputerHackerMan',
		coverUrl: 'https://cfcdn.beatsaver.com/d3bc98fc4dd05a19798b777ac54ca1230c791f3d.jpg',
		characteristic: 'Standard',
		difficulty: 'ExpertPlus',
		modifiers: [],
		bpm: 350,
		duration: 213,
		njs: 21,
		nps: 9.29,
		notes: 1872,
		stars: null,
		status: 'available',
		actionedBy: null,
		pickOrder: null,
		protectedBy: null,
		winner: null,
		previewFile: null
	},
	{
		id: '4082ECBB4816A907B11E31AA9B5A1ED157B12255',
		hash: '4082ECBB4816A907B11E31AA9B5A1ED157B12255',
		key: '44b25',
		songName: 'Duallel Spirit',
		songSubName: '',
		songAuthorName: 'MYUKKE.',
		levelAuthorName: 'yabje & wangyufy',
		coverUrl: 'https://cfcdn.beatsaver.com/4082ecbb4816a907b11e31aa9b5a1ed157b12255.jpg',
		characteristic: 'Standard',
		difficulty: 'ExpertPlus',
		modifiers: [],
		bpm: 120,
		duration: 126,
		njs: 16,
		nps: 5.64,
		notes: 687,
		stars: 7.88,
		status: 'available',
		actionedBy: null,
		pickOrder: null,
		protectedBy: null,
		winner: null,
		previewFile: null
	}
];

export function cloneQualifiersMaps(): PoolMap[] {
	return QUALIFIERS_MAPS.map((m) => ({ ...m, modifiers: [...m.modifiers] }));
}

export function createDefaultState(): OverlayState {
	const maps = cloneQualifiersMaps();
	const sampleMap = maps[1]; // Kobayashi Maru

	return {
		version: 1,
		tournamentName: 'Beat Saber Saba Cup',
		tournamentShort: 'BSSC',
		roundName: 'Qualifiers',
		bestOf: 5,
		scene: 'waiting',
		transition: 'stinger',
		theme: 'default',
		sceneSeq: 1,
		lastDraftEvent: null,
		lastSideSelectEvent: null,
		lastReplayCallEvent: null,
		breakTimeout: {
			active: false,
			guid: null,
			kind: 'technical',
			callerSlot: null,
			callerName: 'Technical Break',
			callerAvatar: '/saba-mark-white.png',
			durationSeconds: 300,
			startedAtMs: null,
			endsAtMs: null,
			source: 'manual'
		},
		p1: {
			id: 'p1',
			scoresaberId: '76561199105171243',
			platformIds: ['76561199105171243'],
			source: 'scoresaber',
			name: 'PatsanMCK',
			avatarUrl: 'https://cdn.scoresaber.com/avatars/76561199105171243.jpg',
			country: 'RU',
			pp: 13811.87,
			seed: 1,
			score: 0,
			replaysRemaining: 1,
			replaysMax: 1
		},
		p2: {
			id: 'p2',
			scoresaberId: '76561198873815741',
			platformIds: ['76561198873815741'],
			source: 'scoresaber',
			name: 'Frepol',
			avatarUrl: 'https://cdn.scoresaber.com/avatars/76561198873815741.jpg',
			country: 'RU',
			pp: 11896.96,
			seed: 2,
			score: 0,
			replaysRemaining: 1,
			replaysMax: 1
		},
		poolName: 'BSSC QUALIFIERS',
		draftFlow: createDraftFlowFromPreset('bo5-7maps'),
		maps,
		activeMapId: sampleMap.id,
		waiting: {
			headline: 'Next Match',
			countdown: {
				remainingSeconds: 300,
				running: false,
				startedAtMs: null,
				targetTimeMs: null,
				scheduledMatchTimeMs: null,
				label: 'Match starts in'
			}
		},
		preview: {
			mapId: sampleMap.id,
			manualFile: null,
			forceBlack: false,
			playing: true,
			muted: false,
			loop: true,
			volume: 0.85,
			showcaseVolume: 0.3,
			showHud: true,
			blurAfterSeconds: 20,
			forceShowcase: false,
			restartToken: 1
		},
		mapEnd: {
			currentResult: {
				mapId: sampleMap.id,
				mapName: sampleMap.songName,
				songAuthorName: sampleMap.songAuthorName,
				levelAuthorName: sampleMap.levelAuthorName,
				difficulty: sampleMap.difficulty,
				modifiers: [],
				coverUrl: sampleMap.coverUrl,
				key: sampleMap.key,
				pickedBy: 'p1',
				p1: {
					accuracy: 96.48,
					score: 842190,
					misses: 0,
					badCuts: 0,
					fullCombo: true
				},
				p2: {
					accuracy: 95.82,
					score: 834910,
					misses: 1,
					badCuts: 0,
					fullCombo: false
				},
				winner: 'p1'
			},
			history: []
		},
		beatkhana: {
			enabled: false,
			wsUrl: 'wss://wss.beatkhana.com',
			apiUrl: 'https://api.beatkhana.com/api',
			tournamentSlug: '',
			tournamentGuid: '',
			overlayGuid: '',
			matchGuid: '',
			oauthClientId: '',
			oauthClientSecret: '',
			oauthScopes: 'ws:read rest:read tournamentassistant',
			authToken: '',
			refreshToken: ''
		},
		gameplay: {
			replay: {
				enabled: true,
				syncKind: 'slow',
				waitSeconds: 30,
				saber: 'beatkhana',
				masterVolume: 0.85,
				hitsoundVolume: 0.8,
				disableGameUI: true,
				hidePlatform: false
			},
			isReplay: false,
			replaySide: null,
			toBeatAccuracy: 0,
			toBeatScore: 0,
			simulateLive: false,
			p1Telemetry: {
				accuracy: 0,
				score: 0,
				combo: 0,
				notesMissed: 0,
				badCuts: 0,
				wallHits: 0,
				bombHits: 0
			},
			p2Telemetry: {
				accuracy: 0,
				score: 0,
				combo: 0,
				notesMissed: 0,
				badCuts: 0,
				wallHits: 0,
				bombHits: 0
			}
		},
		casters: {
			headline: 'Commentary Desk',
			subtitle: 'Live Broadcast Casters',
			cornerEnabled: true,
			cornerScenes: ['gameplay', 'picksbans'],
			slot1UserId: null,
			slot2UserId: null,
			excludedUserIds: [],
			mockEnabled: false
		},
		spotify: {
			cornerEnabled: true,
			cornerPosition: 'bottom-right',
			cornerLayouts: createDefaultSpotifyCornerLayouts('bottom-right'),
			cornerScenes: ['waiting', 'picksbans', 'casters'],
			hideWhenPaused: true,
			showAlbumArt: true,
			previewSample: false,
			autoPauseOnInactiveScene: true,
			autoResumeOnActiveScene: true
		}
	};
}
