import { createDefaultState } from '$lib/defaultState';
import {
	DEFAULT_FALLBACK_AVATAR,
	emptyTelemetry,
	getTeamAvatarUrl,
	getTeamCountry,
	getTeamDisplayName,
	parseMatchStartTimeMs,
	resolveMatchSides,
	resolveSideSelectRolls
} from '$lib/services/beatkhanaProcessor';
import type {
	DiscordRollsLive,
	MapPlayerResult,
	OverlayState,
	PlayedMapResult,
	PlayerInfo,
	PlayerSlot,
	SideSelectEvent
} from '$lib/types';

export function selectActiveMap(d: OverlayState, mapId: string | null): boolean {
	const changed = d.activeMapId !== mapId;
	if (changed) {
		d.gameplay.p1Telemetry = emptyTelemetry();
		d.gameplay.p2Telemetry = emptyTelemetry();
	}
	d.activeMapId = mapId;
	d.preview.mapId = mapId;
	return changed;
}

export function adjustScore(d: OverlayState, slot: PlayerSlot, delta: number): void {
	if (typeof delta !== 'number' || !Number.isFinite(delta)) return;
	const cur = typeof d[slot].score === 'number' && Number.isFinite(d[slot].score) ? d[slot].score : 0;
	d[slot].score = Math.max(0, Math.min(99, Math.floor(cur + delta)));
}

export function toggleReplayAvailable(d: OverlayState, slot: PlayerSlot): void {
	d[slot].replaysMax = 1;
	d[slot].replaysRemaining = (d[slot].replaysRemaining ?? 1) > 0 ? 0 : 1;
}

export function resetReplays(d: OverlayState): void {
	for (const slot of ['p1', 'p2'] as const) {
		d[slot].replaysMax = 1;
		d[slot].replaysRemaining = 1;
	}
	d.gameplay.isReplay = false;
	d.gameplay.replaySide = null;
	d.gameplay.toBeatAccuracy = 0;
	d.gameplay.toBeatScore = 0;
}

export function buildPlayedResult(
	state: OverlayState,
	targetMapId: string,
	form: Record<PlayerSlot, MapPlayerResult>,
	winnerMode: 'auto' | 'p1' | 'p2' | 'draw'
): PlayedMapResult {
	const map =
		state.maps.find((m) => m.id === targetMapId) ??
		state.maps.find((m) => m.id === state.activeMapId) ??
		state.maps[0];
	const clampAcc = (v: unknown): number => {
		const n = typeof v === 'number' ? v : Number(v);
		return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
	};
	const clampNonNegInt = (v: unknown): number => {
		const n = typeof v === 'number' ? v : Number(v);
		return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
	};
	const side = (slot: PlayerSlot): MapPlayerResult => ({
		accuracy: clampAcc(form[slot].accuracy),
		score: clampNonNegInt(form[slot].score),
		misses: clampNonNegInt(form[slot].misses),
		badCuts: clampNonNegInt(form[slot].badCuts),
		fullCombo: Boolean(form[slot].fullCombo)
	});
	const p1 = side('p1');
	const p2 = side('p2');
	const winner: PlayedMapResult['winner'] =
		winnerMode !== 'auto'
			? winnerMode
			: p1.score > p2.score
				? 'p1'
				: p2.score > p1.score
					? 'p2'
					: p1.accuracy > p2.accuracy
						? 'p1'
						: p2.accuracy > p1.accuracy
							? 'p2'
							: 'draw';

	return {
		mapId: map?.id ?? 'custom',
		mapName: map?.songName ?? 'Unknown Map',
		songAuthorName: map?.songAuthorName ?? '',
		levelAuthorName: map?.levelAuthorName ?? '',
		difficulty: map?.difficulty ?? 'ExpertPlus',
		modifiers: [...(map?.modifiers ?? [])],
		coverUrl: map?.coverUrl ?? DEFAULT_FALLBACK_AVATAR,
		key: map?.key ?? '—',
		pickedBy: map?.status === 'tiebreaker' ? 'tb' : map?.status === 'picked' ? map.actionedBy : null,
		p1,
		p2,
		winner
	};
}

export function pushMapResult(
	d: OverlayState,
	result: PlayedMapResult,
	opts: { addPoint: boolean; switchScene: boolean }
): void {
	d.mapEnd.currentResult = result;
	if (opts.addPoint) {
		d.mapEnd.history = [...d.mapEnd.history, result];
		const poolMap = d.maps.find((m) => m.id === result.mapId);
		if (poolMap && (result.winner === 'p1' || result.winner === 'p2')) poolMap.winner = result.winner;
		if (result.winner === 'p1') {
			d.p1.score = Math.min(99, (Number.isFinite(d.p1.score) ? d.p1.score : 0) + 1);
		}
		if (result.winner === 'p2') {
			d.p2.score = Math.min(99, (Number.isFinite(d.p2.score) ? d.p2.score : 0) + 1);
		}
		if (d.draftFlow.awaitingMapPlay) {
			const playedIds = new Set(d.mapEnd.history.map((h) => h.mapId));
			if (!d.maps.some((m) => m.status === 'picked' && !playedIds.has(m.id))) {
				d.draftFlow.awaitingMapPlay = false;
			}
		}
	}
	if (opts.switchScene) {
		d.scene = 'mapend';
		d.sceneSeq += 1;
	}
}

export function removeHistoryEntry(d: OverlayState, idx: number): boolean {
	if (!Number.isInteger(idx) || idx < 0 || idx >= d.mapEnd.history.length) return false;
	const [removed] = d.mapEnd.history.splice(idx, 1);
	if (!removed) return false;
	if (removed.winner === 'p1') d.p1.score = Math.max(0, d.p1.score - 1);
	else if (removed.winner === 'p2') d.p2.score = Math.max(0, d.p2.score - 1);

	const poolMap = d.maps.find((m) => m.id === removed.mapId);
	if (poolMap) {
		const latest = [...d.mapEnd.history].reverse().find((h) => h.mapId === removed.mapId);
		poolMap.winner =
			latest && (latest.winner === 'p1' || latest.winner === 'p2') ? latest.winner : null;
	}

	if (d.mapEnd.history.length > 0) {
		d.mapEnd.currentResult = d.mapEnd.history[d.mapEnd.history.length - 1];
	} else {
		const fallback = createDefaultState().mapEnd.currentResult;
		const blankStats = { accuracy: 0, score: 0, misses: 0, badCuts: 0, fullCombo: false };
		const map = d.maps.find((m) => m.id === d.activeMapId) ?? d.maps[0];
		d.mapEnd.currentResult = map
			? {
					...fallback,
					mapId: map.id,
					mapName: map.songName,
					songAuthorName: map.songAuthorName,
					levelAuthorName: map.levelAuthorName,
					difficulty: map.difficulty,
					modifiers: [...(map.modifiers ?? [])],
					coverUrl: map.coverUrl || fallback.coverUrl,
					key: map.key,
					pickedBy: map.status === 'tiebreaker' ? 'tb' : map.status === 'picked' ? map.actionedBy : null,
					p1: { ...blankStats },
					p2: { ...blankStats },
					winner: null
				}
			: { ...fallback, p1: { ...blankStats }, p2: { ...blankStats }, winner: null };
	}
	return true;
}

export function clearSeriesLog(d: OverlayState): void {
	for (const entry of d.mapEnd.history) {
		if (entry.winner === 'p1') d.p1.score = Math.max(0, d.p1.score - 1);
		else if (entry.winner === 'p2') d.p2.score = Math.max(0, d.p2.score - 1);
	}
	d.mapEnd.history = [];
	for (const m of d.maps) m.winner = null;
}

export function applyUpcomingTeam(
	target: PlayerInfo,
	side: any,
	name: string,
	fallbackSeed: number
): void {
	const t = side?.team;
	Object.assign(target, {
		name,
		avatarUrl: getTeamAvatarUrl(t, DEFAULT_FALLBACK_AVATAR),
		country: getTeamCountry(t, 'XX'),
		scoresaberId: side?.platformId ?? '',
		platformIds: Array.isArray(side?.platformIds) ? [...side.platformIds] : [],
		discordIds: Array.isArray(side?.discordIds) ? [...side.discordIds] : [],
		discordNames: Array.isArray(side?.discordNames) ? [...side.discordNames] : [],
		source: side?.platformSource ?? 'scoresaber',
		seed:
			typeof t?.seed === 'number' && Number.isFinite(t.seed) && t.seed >= 0
				? Math.floor(t.seed)
				: fallbackSeed,
		score:
			typeof side?.points === 'number' && Number.isFinite(side.points)
				? Math.max(0, Math.min(99, Math.floor(side.points)))
				: 0,
		pp: 0,
		replaysMax: 1,
		replaysRemaining: 1
	});
}

export function loadUpcomingMatchIntoWaiting(
	d: OverlayState,
	match: any
): {
	loaded: boolean;
	p1Name?: string;
	p2Name?: string;
	p1EnrichQuery?: string;
	p2EnrichQuery?: string;
} {
	const { side1, side2 } = resolveMatchSides(match);
	if (!side1?.team || !side2?.team) return { loaded: false };
	const p1Name = getTeamDisplayName(side1.team, 'TBD');
	const p2Name = getTeamDisplayName(side2.team, 'TBD');
	const scheduledMs = parseMatchStartTimeMs(match?.scheduledTime ?? match?.startTime ?? null);
	d.waiting.countdown.scheduledMatchTimeMs = scheduledMs;
	if (match.matchType || match.bracketName) d.roundName = String(match.matchType || match.bracketName);
	if (typeof match.maxScore === 'number' && Number.isFinite(match.maxScore) && match.maxScore > 0) {
		d.bestOf = Math.min(15, Math.max(1, Math.floor(match.maxScore) * 2 - 1));
	}
	applyUpcomingTeam(d.p1, side1, p1Name, 1);
	applyUpcomingTeam(d.p2, side2, p2Name, 2);
	d.gameplay.p1Telemetry = emptyTelemetry();
	d.gameplay.p2Telemetry = emptyTelemetry();
	return {
		loaded: true,
		p1Name,
		p2Name,
		p1EnrichQuery: side1.platformId || p1Name,
		p2EnrichQuery: side2.platformId || p2Name
	};
}

export function buildSideSelectEvent(
	d: OverlayState,
	winnerSlot: PlayerSlot,
	discordRolls: DiscordRollsLive
): SideSelectEvent {
	const rollInfo = resolveSideSelectRolls(d.p1, d.p2, winnerSlot, discordRolls);
	return {
		seq: (d.lastSideSelectEvent?.seq ?? 0) + 1,
		winnerSlot,
		p1Name: d.p1.name,
		p1Avatar: d.p1.avatarUrl,
		p2Name: d.p2.name,
		p2Avatar: d.p2.avatarUrl,
		roundName: d.roundName,
		source: 'manual',
		...rollInfo
	};
}

export function buildResetOverlay(current: OverlayState): OverlayState {
	const fresh = createDefaultState();
	fresh.sceneSeq = (current.sceneSeq ?? 1) + 1;
	fresh.beatkhana = { ...structuredClone(current.beatkhana), swapSides: false };
	fresh.casters = structuredClone(current.casters);
	fresh.spotify = structuredClone(current.spotify);
	return fresh;
}
