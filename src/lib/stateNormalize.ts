import { VALID_CORNER_POSITIONS, normalizeCornerLayouts } from './cornerLayout';
import { cloneQualifiersMaps, createDefaultState } from './defaultState';
import { sanitizeMediaUrl, validateBeatKhanaClientUrl } from './mediaUrl';
import { BEAT_SABER_MODIFIERS, toggleModifierList } from './modifiers';
import { saberOptions, type ReplaySaberModel } from './replayOptions';
import { stripBeatKhanaSecrets } from './shared/runtimeHelpers.mjs';
import { SPOTIFY_OVERLAY_SCENES } from './spotify';
import type {
	DraftActionType,
	DraftHistoryEntry,
	DraftStatus,
	LivePlayerTelemetry,
	MapPlayerResult,
	OverlayState,
	OverlayTheme,
	PlayedMapResult,
	PlayerInfo,
	PlayerSlot,
	PoolMap,
	ReplayCallEvent,
	SceneId,
	SideSelectEvent,
	TransitionStyle
} from './types';

export const VALID_SCENES_LIST: readonly SceneId[] = SPOTIFY_OVERLAY_SCENES;
const VALID_SCENES = new Set<string>(VALID_SCENES_LIST);
const VALID_TRANSITIONS = new Set<string>(['stinger', 'shutter', 'cut']);
const VALID_THEMES = new Set<string>(['default', 'winter']);
const VALID_DIFFS = new Set<string>(['Easy', 'Normal', 'Hard', 'Expert', 'ExpertPlus']);
const VALID_STATUS = new Set<string>(['available', 'picked', 'banned', 'tiebreaker']);
const VALID_ACTIONS = new Set<string>(['protect', 'ban', 'pick', 'tiebreaker']);
const VALID_CORNERS = new Set<string>(VALID_CORNER_POSITIONS);
const VALID_SABERS = new Set<string>(saberOptions.map((o) => o.value));
const VALID_MODIFIERS = new Set<string>(BEAT_SABER_MODIFIERS.map((m) => m.code));

const BASE_TEMPLATE = createDefaultState();
const BASE_MAP = BASE_TEMPLATE.maps[0];

const MAX_MAPS = 200;
const MAX_HISTORY = 200;
const MAX_DRAFT_STEPS = 64;
const MAX_STR_ARRAY = 200;

const asStr = (v: unknown, fb: string, maxLen = 512): string =>
	typeof v === 'string' ? (v.length > maxLen ? v.slice(0, maxLen) : v) : fb;
const asAvatarUrl = (v: unknown, fb: string): string =>
	sanitizeMediaUrl(v, fb, { allowRasterDataUri: true });
const asCoverUrl = (v: unknown, fb: string): string => sanitizeMediaUrl(v, fb);
const asBool = (v: unknown, fb: boolean): boolean => (typeof v === 'boolean' ? v : fb);
const asNum = (v: unknown, fb: number, min = -Infinity, max = Infinity): number =>
	typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fb;
const asInt = (v: unknown, fb: number, min = -Infinity, max = Infinity): number =>
	Math.floor(asNum(v, fb, min, max));
const asSlot = (v: unknown): PlayerSlot | null => (v === 'p1' || v === 'p2' ? v : null);
const isObj = (v: unknown): v is Record<string, any> =>
	Boolean(v && typeof v === 'object' && !Array.isArray(v));
const EMPTY_OBJ: Record<string, any> = Object.freeze({});
const asObj = (v: unknown): Record<string, any> => (isObj(v) ? v : EMPTY_OBJ);

function asStrArray(
	v: unknown,
	fb?: readonly string[],
	maxItems = MAX_STR_ARRAY,
	maxLen = 256
): string[] {
	if (!Array.isArray(v)) return fb ? [...fb] : [];
	const out: string[] = [];
	for (let i = 0; i < v.length && out.length < maxItems; i++) {
		if (typeof v[i] === 'string' && v[i].length > 0) {
			out.push(v[i].length > maxLen ? v[i].slice(0, maxLen) : v[i]);
		}
	}
	return out;
}

function asUniqueScenes(v: unknown, fb: readonly SceneId[]): SceneId[] {
	if (!Array.isArray(v)) return [...fb];
	const seen = new Set<SceneId>();
	const out: SceneId[] = [];
	for (let i = 0; i < v.length; i++) {
		const s = v[i];
		if (typeof s === 'string' && VALID_SCENES.has(s) && !seen.has(s as SceneId)) {
			seen.add(s as SceneId);
			out.push(s as SceneId);
		}
	}
	return out;
}

function normalizeModifiersList(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	let out: string[] = [];
	for (let i = 0; i < raw.length; i++) {
		if (typeof raw[i] !== 'string') continue;
		const code = raw[i].trim().toUpperCase();
		if (VALID_MODIFIERS.has(code) && !out.includes(code)) {
			out = toggleModifierList(out, code);
		}
	}
	return out;
}

function normalizeLastDraftEvent(raw: unknown): OverlayState['lastDraftEvent'] {
	if (!isObj(raw) || typeof raw.seq !== 'number' || !Number.isFinite(raw.seq) || raw.seq < 0) return null;
	if (typeof raw.mapId !== 'string' || !raw.mapId) return null;
	const kind =
		raw.kind === 'pick' || raw.kind === 'ban' || raw.kind === 'protect' || raw.kind === 'tb' || raw.kind === 'clear'
			? raw.kind
			: null;
	if (!kind) return null;
	return { seq: Math.floor(raw.seq), mapId: raw.mapId, kind, by: asSlot(raw.by) };
}

function normalizeSideSelectEvent(raw: unknown): SideSelectEvent | null {
	if (!isObj(raw) || typeof raw.seq !== 'number' || !Number.isFinite(raw.seq) || raw.seq < 0) return null;
	const winnerSlot = asSlot(raw.winnerSlot);
	if (!winnerSlot) return null;
	return {
		seq: Math.floor(raw.seq),
		winnerSlot,
		p1Name: asStr(raw.p1Name, ''),
		p1Avatar: asAvatarUrl(raw.p1Avatar, ''),
		p2Name: asStr(raw.p2Name, ''),
		p2Avatar: asAvatarUrl(raw.p2Avatar, ''),
		...(typeof raw.roundName === 'string' ? { roundName: asStr(raw.roundName, '', 160) } : {}),
		...(raw.p1Roll === null || (typeof raw.p1Roll === 'number' && Number.isFinite(raw.p1Roll)) ? { p1Roll: raw.p1Roll } : {}),
		...(raw.p2Roll === null || (typeof raw.p2Roll === 'number' && Number.isFinite(raw.p2Roll)) ? { p2Roll: raw.p2Roll } : {}),
		...(raw.rollWinnerSlot === null || raw.rollWinnerSlot === 'p1' || raw.rollWinnerSlot === 'p2'
			? { rollWinnerSlot: raw.rollWinnerSlot }
			: {}),
		...(raw.rollWinnerName === null || typeof raw.rollWinnerName === 'string'
			? { rollWinnerName: raw.rollWinnerName }
			: {}),
		...(raw.rollWinnerChose === null || raw.rollWinnerChose === 'team1' || raw.rollWinnerChose === 'team2'
			? { rollWinnerChose: raw.rollWinnerChose }
			: {}),
		...(raw.source === 'manual' || raw.source === 'beatkhana' ? { source: raw.source } : {})
	};
}

function normalizeReplayCallEvent(raw: unknown): ReplayCallEvent | null {
	if (!isObj(raw) || typeof raw.seq !== 'number' || !Number.isFinite(raw.seq) || raw.seq < 0) return null;
	const callerSlot = asSlot(raw.callerSlot);
	if (!callerSlot) return null;
	const replaysMax = asInt(raw.replaysMax, 1, 1, 20);
	const safeMapCover =
		typeof raw.mapCoverUrl === 'string' ? asCoverUrl(raw.mapCoverUrl, '') : undefined;
	return {
		seq: Math.floor(raw.seq),
		callerSlot,
		callerName: asStr(raw.callerName, ''),
		callerAvatar: asAvatarUrl(raw.callerAvatar, ''),
		replaysRemaining: asInt(raw.replaysRemaining, 0, 0, replaysMax),
		replaysMax,
		...(typeof raw.mapName === 'string' ? { mapName: asStr(raw.mapName, '', 240) } : {}),
		...(safeMapCover ? { mapCoverUrl: safeMapCover } : {}),
		...(typeof raw.toBeatAccuracy === 'number' && Number.isFinite(raw.toBeatAccuracy)
			? { toBeatAccuracy: Math.max(0, Math.min(100, raw.toBeatAccuracy)) }
			: {}),
		...(typeof raw.toBeatScore === 'number' && Number.isFinite(raw.toBeatScore)
			? { toBeatScore: Math.max(0, Math.floor(raw.toBeatScore)) }
			: {}),
		...(typeof raw.roundName === 'string' ? { roundName: raw.roundName } : {})
	};
}

function normalizeDraftHistoryEntry(raw: unknown): DraftHistoryEntry | null {
	if (!isObj(raw) || typeof raw.mapId !== 'string' || !raw.mapId) return null;
	if (!VALID_ACTIONS.has(raw.action)) return null;
	const prevStatus = VALID_STATUS.has(raw.prevStatus) ? (raw.prevStatus as DraftStatus) : 'available';
	return {
		stepIndex: asInt(raw.stepIndex, 0, 0),
		mapId: raw.mapId,
		action: raw.action as DraftActionType,
		actor: raw.action === 'tiebreaker' ? null : asSlot(raw.actor),
		prevStatus,
		prevActionedBy: asSlot(raw.prevActionedBy),
		prevPickOrder: typeof raw.prevPickOrder === 'number' && Number.isFinite(raw.prevPickOrder) ? Math.floor(raw.prevPickOrder) : null,
		prevProtectedBy: asSlot(raw.prevProtectedBy),
		...(typeof raw.autoAssigned === 'boolean' ? { autoAssigned: raw.autoAssigned } : {})
	};
}

function normalizePlayerSlot(raw: unknown, base: PlayerInfo): PlayerInfo {
	if (!isObj(raw)) return { ...base, platformIds: [...(base.platformIds ?? [])] };
	const replaysMax = asInt(raw.replaysMax, base.replaysMax, 1, 20);
	const rawRemaining = asInt(raw.replaysRemaining, base.replaysRemaining, 0, replaysMax);
	return {
		id: asStr(raw.id, base.id),
		scoresaberId: typeof raw.scoresaberId === 'number' ? String(raw.scoresaberId) : asStr(raw.scoresaberId, base.scoresaberId),
		platformIds: Array.isArray(raw.platformIds) ? asStrArray(raw.platformIds) : [...(base.platformIds ?? [])],
		...(Array.isArray(raw.discordIds) ? { discordIds: asStrArray(raw.discordIds) } : {}),
		...(Array.isArray(raw.discordNames) ? { discordNames: asStrArray(raw.discordNames) } : {}),
		source: raw.source === 'beatleader' ? 'beatleader' : 'scoresaber',
		name: asStr(raw.name, base.name, 160),
		avatarUrl: asAvatarUrl(raw.avatarUrl, base.avatarUrl),
		country: asStr(raw.country, base.country, 16),
		pp: asNum(raw.pp, base.pp, 0),
		seed: asInt(raw.seed, base.seed, 0),
		score: asInt(raw.score, base.score, 0, 99),
		replaysMax,
		replaysRemaining: Math.min(rawRemaining, replaysMax)
	};
}

function normalizePoolMap(raw: Record<string, any>, idx: number): PoolMap {
	const diff = VALID_DIFFS.has(raw.difficulty) ? (raw.difficulty as PoolMap['difficulty']) : 'ExpertPlus';
	const status = VALID_STATUS.has(raw.status) ? (raw.status as DraftStatus) : 'available';
	const isBanned = status === 'banned';
	return {
		id: asStr(raw.id, `map-${idx}`),
		hash: asStr(raw.hash, ''),
		key: asStr(raw.key, '—'),
		songName: asStr(raw.songName, 'Unknown Map'),
		songSubName: asStr(raw.songSubName, ''),
		songAuthorName: asStr(raw.songAuthorName, ''),
		levelAuthorName: asStr(raw.levelAuthorName, ''),
		coverUrl: asCoverUrl(raw.coverUrl, BASE_MAP.coverUrl),
		characteristic: asStr(raw.characteristic, 'Standard', 64),
		difficulty: diff,
		modifiers: normalizeModifiersList(raw.modifiers),
		bpm: asNum(raw.bpm, 0, 0, 2000),
		duration: asNum(raw.duration, 0, 0, 86400),
		njs: asNum(raw.njs, 0, 0, 100),
		nps: asNum(raw.nps, 0, 0, 200),
		notes: asInt(raw.notes, 0, 0, 1_000_000),
		stars:
			typeof raw.stars === 'number' && Number.isFinite(raw.stars) && raw.stars >= 0
				? Math.min(100, raw.stars)
				: null,
		status,
		actionedBy: asSlot(raw.actionedBy),
		pickOrder: status === 'picked' && typeof raw.pickOrder === 'number' && Number.isFinite(raw.pickOrder) ? Math.floor(raw.pickOrder) : null,
		protectedBy: isBanned ? null : asSlot(raw.protectedBy),
		winner: isBanned ? null : asSlot(raw.winner),
		previewFile: typeof raw.previewFile === 'string' && raw.previewFile ? raw.previewFile : null
	};
}

function normalizeMapPlayerResult(raw: unknown, fb: MapPlayerResult): MapPlayerResult {
	if (!isObj(raw)) return { ...fb };
	return {
		accuracy: asNum(raw.accuracy, fb.accuracy, 0, 100),
		score: asInt(raw.score, fb.score, 0),
		misses: asInt(raw.misses, fb.misses, 0),
		badCuts: asInt(raw.badCuts, fb.badCuts, 0),
		fullCombo: asBool(raw.fullCombo, fb.fullCombo)
	};
}

function normalizePlayedResult(raw: unknown, base: PlayedMapResult, clearScores = false): PlayedMapResult {
	const zero: MapPlayerResult = { accuracy: 0, score: 0, misses: 0, badCuts: 0, fullCombo: false };
	if (!isObj(raw)) {
		return {
			...base,
			modifiers: [],
			p1: clearScores ? { ...zero } : { ...base.p1 },
			p2: clearScores ? { ...zero } : { ...base.p2 }
		};
	}
	const pickedBy = raw.pickedBy === 'p1' || raw.pickedBy === 'p2' || raw.pickedBy === 'tb' ? raw.pickedBy : null;
	const winner = raw.winner === 'p1' || raw.winner === 'p2' || raw.winner === 'draw' ? raw.winner : null;
	return {
		mapId: asStr(raw.mapId, base.mapId),
		mapName: asStr(raw.mapName, base.mapName),
		songAuthorName: asStr(raw.songAuthorName, base.songAuthorName),
		levelAuthorName: asStr(raw.levelAuthorName, base.levelAuthorName),
		difficulty: VALID_DIFFS.has(raw.difficulty) ? raw.difficulty : base.difficulty,
		modifiers: normalizeModifiersList(raw.modifiers),
		coverUrl: asCoverUrl(raw.coverUrl, base.coverUrl),
		key: asStr(raw.key, base.key),
		pickedBy,
		p1: normalizeMapPlayerResult(raw.p1, clearScores ? zero : base.p1),
		p2: normalizeMapPlayerResult(raw.p2, clearScores ? zero : base.p2),
		winner
	};
}

export function normalizeTelemetry(raw: unknown, base: LivePlayerTelemetry): LivePlayerTelemetry {
	if (!isObj(raw)) return { ...base };
	const out: LivePlayerTelemetry = {
		accuracy: asNum(raw.accuracy, 0, 0, 100),
		score: asInt(raw.score, 0, 0),
		combo: asInt(raw.combo, 0, 0),
		notesMissed: asInt(raw.notesMissed, 0, 0),
		badCuts: asInt(raw.badCuts, 0, 0),
		wallHits: asInt(raw.wallHits, 0, 0),
		bombHits: asInt(raw.bombHits, 0, 0)
	};
	if (typeof raw.songPosition === 'number' && Number.isFinite(raw.songPosition) && raw.songPosition >= 0) out.songPosition = raw.songPosition;
	if (typeof raw.scoreWithModifiers === 'number' && Number.isFinite(raw.scoreWithModifiers) && raw.scoreWithModifiers >= 0) out.scoreWithModifiers = Math.floor(raw.scoreWithModifiers);
	if (typeof raw.maxScore === 'number' && Number.isFinite(raw.maxScore) && raw.maxScore >= 0) out.maxScore = Math.floor(raw.maxScore);
	if (typeof raw.maxScoreWithModifiers === 'number' && Number.isFinite(raw.maxScoreWithModifiers) && raw.maxScoreWithModifiers >= 0) out.maxScoreWithModifiers = Math.floor(raw.maxScoreWithModifiers);
	if (typeof raw.maxCombo === 'number' && Number.isFinite(raw.maxCombo) && raw.maxCombo >= 0) out.maxCombo = Math.floor(raw.maxCombo);
	if (typeof raw.playerHealth === 'number' && Number.isFinite(raw.playerHealth)) out.playerHealth = Math.max(0, Math.min(1, raw.playerHealth));
	return out;
}

export function normalizeState(parsed: Partial<OverlayState> | null | undefined): OverlayState {
	const p = asObj(parsed);
	const base = BASE_TEMPLATE;

	let maps: PoolMap[];
	if (Array.isArray(p.maps)) {
		maps = [];
		const seenIds = new Set<string>();
		for (let i = 0; i < p.maps.length && maps.length < MAX_MAPS; i++) {
			if (isObj(p.maps[i])) {
				const nm = normalizePoolMap(p.maps[i], maps.length);
				if (!seenIds.has(nm.id)) {
					seenIds.add(nm.id);
					maps.push(nm);
				}
			}
		}
	} else {
		maps = cloneQualifiersMaps();
	}

	const validScene: SceneId =
		typeof p.scene === 'string' && VALID_SCENES.has(p.scene) ? (p.scene as SceneId) : base.scene;
	const validTransition: TransitionStyle =
		typeof p.transition === 'string' && VALID_TRANSITIONS.has(p.transition)
			? (p.transition as TransitionStyle)
			: base.transition;
	const validTheme: OverlayTheme =
		typeof p.theme === 'string' && VALID_THEMES.has(p.theme)
			? (p.theme as OverlayTheme)
			: base.theme;

	const rawSp = asObj(p.spotify);
	const spotifyFallbackPos: OverlayState['spotify']['cornerPosition'] =
		typeof rawSp.cornerPosition === 'string' && VALID_CORNERS.has(rawSp.cornerPosition)
			? (rawSp.cornerPosition as OverlayState['spotify']['cornerPosition'])
			: base.spotify.cornerPosition;

	const rawBt = asObj(p.breakTimeout);
	const rawWait = asObj(p.waiting);
	const rawCd = asObj(rawWait.countdown);
	const rawPv = asObj(p.preview);
	const rawMe = asObj(p.mapEnd);
	const rawBk = asObj(p.beatkhana);
	const rawGp = asObj(p.gameplay);
	const rawRp = asObj(rawGp.replay);
	const rawDf = isObj(p.draftFlow) ? p.draftFlow : null;
	const rawCas = asObj(p.casters);

	const steps =
		rawDf && Array.isArray(rawDf.steps)
			? rawDf.steps
					.filter((s: unknown): s is Record<string, any> => isObj(s) && VALID_ACTIONS.has(s.action))
					.slice(0, MAX_DRAFT_STEPS)
					.map((s) => ({
						action: s.action as DraftActionType,
						actor: s.action === 'tiebreaker' ? null : asSlot(s.actor)
					}))
			: base.draftFlow.steps.map((s) => ({ ...s }));

	const history: OverlayState['mapEnd']['history'] = [];
	if (Array.isArray(rawMe.history)) {
		for (let i = 0; i < rawMe.history.length && history.length < MAX_HISTORY; i++) {
			if (isObj(rawMe.history[i])) {
				history.push(normalizePlayedResult(rawMe.history[i], base.mapEnd.currentResult, true));
			}
		}
	}

	const draftHistory: DraftHistoryEntry[] = [];
	if (rawDf && Array.isArray(rawDf.history)) {
		for (let i = 0; i < rawDf.history.length && draftHistory.length < MAX_HISTORY; i++) {
			const h = normalizeDraftHistoryEntry(rawDf.history[i]);
			if (h) draftHistory.push(h);
		}
	}

	const wsUrlCheck = validateBeatKhanaClientUrl(rawBk.wsUrl, 'ws');
	const apiUrlCheck = validateBeatKhanaClientUrl(rawBk.apiUrl, 'api');

	return {
		version: 1,
		tournamentName: asStr(p.tournamentName, base.tournamentName),
		tournamentShort: asStr(p.tournamentShort, base.tournamentShort),
		roundName: asStr(p.roundName, base.roundName),
		bestOf: asInt(p.bestOf, base.bestOf, 1, 15),
		scene: validScene,
		transition: validTransition,
		theme: validTheme,
		sceneSeq: asInt(p.sceneSeq, base.sceneSeq, 0),
		lastDraftEvent: normalizeLastDraftEvent(p.lastDraftEvent),
		lastSideSelectEvent: normalizeSideSelectEvent(p.lastSideSelectEvent),
		lastReplayCallEvent: normalizeReplayCallEvent(p.lastReplayCallEvent),
		breakTimeout: {
			active: asBool(rawBt.active, false),
			guid: typeof rawBt.guid === 'string' && rawBt.guid ? rawBt.guid : null,
			kind: rawBt.kind === 'team' ? 'team' : 'technical',
			callerSlot: asSlot(rawBt.callerSlot),
			callerName: asStr(rawBt.callerName, base.breakTimeout.callerName, 160),
			callerAvatar: asAvatarUrl(rawBt.callerAvatar, base.breakTimeout.callerAvatar),
			durationSeconds: asInt(rawBt.durationSeconds, base.breakTimeout.durationSeconds, 0, 86400),
			startedAtMs: typeof rawBt.startedAtMs === 'number' && Number.isFinite(rawBt.startedAtMs) ? rawBt.startedAtMs : null,
			endsAtMs: typeof rawBt.endsAtMs === 'number' && Number.isFinite(rawBt.endsAtMs) ? rawBt.endsAtMs : null,
			source: rawBt.source === 'beatkhana' ? 'beatkhana' : 'manual'
		},
		p1: normalizePlayerSlot(p.p1, base.p1),
		p2: normalizePlayerSlot(p.p2, base.p2),
		poolName: asStr(p.poolName, base.poolName),
		draftFlow: rawDf
			? {
					presetId: asStr(rawDf.presetId, base.draftFlow.presetId),
					flowName: asStr(rawDf.flowName, base.draftFlow.flowName),
					steps,
					currentStepIndex: asInt(rawDf.currentStepIndex, 0, 0, steps.length),
					flipped: asBool(rawDf.flipped, false),
					autoTiebreaker: asBool(rawDf.autoTiebreaker, true),
					history: draftHistory,
					...(typeof rawDf.bkMatchGuid === 'string' || rawDf.bkMatchGuid === null ? { bkMatchGuid: rawDf.bkMatchGuid } : {}),
					...(typeof rawDf.bkFlowSignature === 'string' || rawDf.bkFlowSignature === null
						? { bkFlowSignature: rawDf.bkFlowSignature }
						: {}),
					...(typeof rawDf.bkMapActionCount === 'number' && Number.isFinite(rawDf.bkMapActionCount)
						? { bkMapActionCount: Math.max(0, Math.floor(rawDf.bkMapActionCount)) }
						: {}),
					...(typeof rawDf.bkSide1TeamGuid === 'string' || rawDf.bkSide1TeamGuid === null
						? { bkSide1TeamGuid: rawDf.bkSide1TeamGuid }
						: {}),
					...(typeof rawDf.bkDecideTeamsCount === 'number' && Number.isFinite(rawDf.bkDecideTeamsCount)
						? { bkDecideTeamsCount: Math.max(0, Math.floor(rawDf.bkDecideTeamsCount)) }
						: {}),
					...(typeof rawDf.bkReplaySignature === 'string' || rawDf.bkReplaySignature === null
						? { bkReplaySignature: rawDf.bkReplaySignature }
						: {}),
					...(typeof rawDf.manualProtectsDone === 'boolean' ? { manualProtectsDone: rawDf.manualProtectsDone } : {}),
					...(typeof rawDf.awaitingMapPlay === 'boolean' ? { awaitingMapPlay: rawDf.awaitingMapPlay } : {})
				}
			: {
					...base.draftFlow,
					steps,
					history: []
				},
		maps,
		activeMapId:
			typeof p.activeMapId === 'string'
				? p.activeMapId || null
				: p.activeMapId === null
					? null
					: base.activeMapId,
		waiting: {
			headline: asStr(rawWait.headline, base.waiting.headline),
			countdown: {
				remainingSeconds: asInt(rawCd.remainingSeconds, base.waiting.countdown.remainingSeconds, 0, 31_536_000),
				running: asBool(rawCd.running, false),
				startedAtMs: typeof rawCd.startedAtMs === 'number' && Number.isFinite(rawCd.startedAtMs) ? rawCd.startedAtMs : null,
				targetTimeMs: typeof rawCd.targetTimeMs === 'number' && Number.isFinite(rawCd.targetTimeMs) ? rawCd.targetTimeMs : null,
				scheduledMatchTimeMs: typeof rawCd.scheduledMatchTimeMs === 'number' && Number.isFinite(rawCd.scheduledMatchTimeMs) ? rawCd.scheduledMatchTimeMs : null,
				label: asStr(rawCd.label, base.waiting.countdown.label)
			}
		},
		preview: {
			mapId:
				typeof rawPv.mapId === 'string'
					? rawPv.mapId || null
					: rawPv.mapId === null
						? null
						: base.preview.mapId,
			manualFile: typeof rawPv.manualFile === 'string' && rawPv.manualFile ? rawPv.manualFile : null,
			forceBlack: asBool(rawPv.forceBlack, false),
			playing: asBool(rawPv.playing, base.preview.playing),
			muted: asBool(rawPv.muted, false),
			loop: asBool(rawPv.loop, true),
			volume: asNum(rawPv.volume, base.preview.volume, 0, 1),
			showcaseVolume: asNum(rawPv.showcaseVolume, base.preview.showcaseVolume, 0, 1),
			showHud: asBool(rawPv.showHud, true),
			blurAfterSeconds: asNum(rawPv.blurAfterSeconds, base.preview.blurAfterSeconds, 0, 3600),
			forceShowcase: asBool(rawPv.forceShowcase, false),
			restartToken: asInt(rawPv.restartToken, base.preview.restartToken, 0)
		},
		mapEnd: {
			currentResult: isObj(rawMe.currentResult)
				? normalizePlayedResult(rawMe.currentResult, base.mapEnd.currentResult)
				: { ...base.mapEnd.currentResult, modifiers: [], p1: { ...base.mapEnd.currentResult.p1 }, p2: { ...base.mapEnd.currentResult.p2 } },
			history
		},
		beatkhana: {
			enabled: asBool(rawBk.enabled, false),
			wsUrl: wsUrlCheck.ok ? wsUrlCheck.url : base.beatkhana.wsUrl,
			apiUrl: apiUrlCheck.ok ? apiUrlCheck.url : base.beatkhana.apiUrl,
			tournamentSlug: asStr(rawBk.tournamentSlug, '', 160),
			tournamentGuid: asStr(rawBk.tournamentGuid, '', 128),
			overlayGuid: asStr(rawBk.overlayGuid, '', 128),
			matchGuid: asStr(rawBk.matchGuid, '', 128),
			oauthClientId: asStr(rawBk.oauthClientId, '', 256),
			oauthClientSecret: asStr(rawBk.oauthClientSecret, '', 512),
			oauthScopes: asStr(rawBk.oauthScopes, base.beatkhana.oauthScopes, 256),
			authToken: asStr(rawBk.authToken, '', 4096),
			refreshToken: asStr(rawBk.refreshToken, '', 4096),
			...(typeof rawBk.hasAuthToken === 'boolean' ? { hasAuthToken: rawBk.hasAuthToken } : {}),
			...(typeof rawBk.hasRefreshToken === 'boolean' ? { hasRefreshToken: rawBk.hasRefreshToken } : {}),
			...(typeof rawBk.hasClientSecret === 'boolean' ? { hasClientSecret: rawBk.hasClientSecret } : {}),
			...(typeof rawBk.swapSides === 'boolean' ? { swapSides: rawBk.swapSides } : {})
		},
		gameplay: {
			replay: {
				enabled: asBool(rawRp.enabled, base.gameplay.replay.enabled),
				syncKind: rawRp.syncKind === 'wait-for-all' ? 'wait-for-all' : 'slow',
				waitSeconds: asNum(rawRp.waitSeconds, base.gameplay.replay.waitSeconds, 1, 60),
				saber:
					typeof rawRp.saber === 'string' && VALID_SABERS.has(rawRp.saber)
						? (rawRp.saber as ReplaySaberModel)
						: base.gameplay.replay.saber,
				masterVolume: asNum(rawRp.masterVolume, base.gameplay.replay.masterVolume, 0, 1),
				hitsoundVolume: asNum(rawRp.hitsoundVolume, base.gameplay.replay.hitsoundVolume, 0, 1),
				disableGameUI: asBool(rawRp.disableGameUI, base.gameplay.replay.disableGameUI),
				hidePlatform: asBool(rawRp.hidePlatform, base.gameplay.replay.hidePlatform)
			},
			isReplay: asBool(rawGp.isReplay, false),
			replaySide: rawGp.replaySide === 'left' || rawGp.replaySide === 'right' ? rawGp.replaySide : null,
			toBeatAccuracy: asNum(rawGp.toBeatAccuracy, 0, 0, 100),
			toBeatScore: asInt(rawGp.toBeatScore, 0, 0),
			simulateLive: asBool(rawGp.simulateLive, false),
			p1Telemetry: normalizeTelemetry(rawGp.p1Telemetry, base.gameplay.p1Telemetry),
			p2Telemetry: normalizeTelemetry(rawGp.p2Telemetry, base.gameplay.p2Telemetry)
		},
		casters: {
			headline: asStr(rawCas.headline, base.casters.headline),
			subtitle: asStr(rawCas.subtitle, base.casters.subtitle),
			cornerEnabled: asBool(rawCas.cornerEnabled, base.casters.cornerEnabled),
			cornerScenes: asUniqueScenes(rawCas.cornerScenes, base.casters.cornerScenes),
			slot1UserId: typeof rawCas.slot1UserId === 'string' && rawCas.slot1UserId ? rawCas.slot1UserId : null,
			slot2UserId: typeof rawCas.slot2UserId === 'string' && rawCas.slot2UserId ? rawCas.slot2UserId : null,
			excludedUserIds: asStrArray(rawCas.excludedUserIds, base.casters.excludedUserIds),
			mockEnabled: asBool(rawCas.mockEnabled, false)
		},
		spotify: {
			cornerEnabled: asBool(rawSp.cornerEnabled, base.spotify.cornerEnabled),
			cornerPosition: spotifyFallbackPos,
			cornerLayouts: normalizeCornerLayouts(
				isObj(rawSp.cornerLayouts) ? rawSp.cornerLayouts : undefined,
				SPOTIFY_OVERLAY_SCENES,
				spotifyFallbackPos,
				128
			),
			cornerScenes: asUniqueScenes(rawSp.cornerScenes, base.spotify.cornerScenes),
			hideWhenPaused: asBool(rawSp.hideWhenPaused, base.spotify.hideWhenPaused),
			showAlbumArt: asBool(rawSp.showAlbumArt, base.spotify.showAlbumArt),
			previewSample: asBool(rawSp.previewSample, false),
			autoPauseOnInactiveScene: asBool(rawSp.autoPauseOnInactiveScene, base.spotify.autoPauseOnInactiveScene),
			autoResumeOnActiveScene: asBool(rawSp.autoResumeOnActiveScene, base.spotify.autoResumeOnActiveScene)
		}
	};
}

export function stripSecrets(next: OverlayState): OverlayState {
	return stripBeatKhanaSecrets(next) as OverlayState;
}
