import { computeSyncedFlowStepIndex, parseBeatKhanaFlowSteps } from '$lib/draftFlows';
import type { OverlayState, PlayedMapResult, PlayerSlot, PoolMap } from '$lib/types';

export interface ReplayDetection {
	isReplay: boolean;
	replaySide: 'left' | 'right' | null;
	toBeatAccuracy: number;
	toBeatScore: number;
}

export interface ResolvedTeamSlot {
	teamGuid: string | null;
	team: any;
	points: number | null;
	replaysRemaining: number | null;
	userGuids: string[];
	platformId: string | null;
	platformIds: string[];
	platformSource: 'scoresaber' | 'beatleader';
}

function normalizeDiff(raw: string | number | undefined): PoolMap['difficulty'] {
	if (typeof raw === 'number') {
		const byNum: PoolMap['difficulty'][] = ['Easy', 'Normal', 'Hard', 'Expert', 'ExpertPlus'];
		return byNum[raw] ?? 'ExpertPlus';
	}
	const lower = String(raw ?? 'expertplus')
		.toLowerCase()
		.replace(/[^a-z]/g, '');
	if (lower === 'easy') return 'Easy';
	if (lower === 'normal') return 'Normal';
	if (lower === 'hard') return 'Hard';
	if (lower === 'expert') return 'Expert';
	return 'ExpertPlus';
}

function extractUserGuidsFromTeamObj(team: any): string[] {
	const guids: string[] = [];
	if (team?.captain?.guid) guids.push(String(team.captain.guid));
	if (Array.isArray(team?.members)) {
		for (const m of team.members) {
			if (m?.teamMember?.guid) guids.push(String(m.teamMember.guid));
			else if (m?.user?.guid) guids.push(String(m.user.guid));
			else if (m?.guid) guids.push(String(m.guid));
		}
	}
	return [...new Set(guids)];
}

function extractPlatformIdentity(captain: any): {
	id: string | null;
	allIds: string[];
	source: 'scoresaber' | 'beatleader';
} {
	if (!captain) return { id: null, allIds: [], source: 'scoresaber' };

	const rawCandidates = [
		captain.scoresaberId,
		captain.ssSteamId,
		captain.ssOculusPCId,
		captain.ssQuestId,
		captain.beatleaderId,
		captain.blSteamId,
		captain.blOculusPCId,
		captain.blQuestId
	]
		.map((v) => (v != null ? String(v).trim() : ''))
		.filter((v) => /^\d+$/.test(v));

	const allIds = [...new Set(rawCandidates)];

	// ScoreSaber priority (matching user preference)
	const ssId =
		captain.scoresaberId ||
		captain.ssSteamId ||
		captain.ssOculusPCId ||
		captain.ssQuestId ||
		null;
	if (ssId && /^\d+$/.test(String(ssId).trim())) {
		return { id: String(ssId).trim(), allIds, source: 'scoresaber' };
	}

	// BeatLeader fallback
	const blId =
		captain.beatleaderId ||
		captain.blSteamId ||
		captain.blOculusPCId ||
		captain.blQuestId ||
		null;
	if (blId && /^\d+$/.test(String(blId).trim())) {
		return { id: String(blId).trim(), allIds, source: 'beatleader' };
	}

	return { id: allIds[0] ?? null, allIds, source: 'scoresaber' };
}

function extractPlatformIdentityFromTeam(team: any): {
	id: string | null;
	allIds: string[];
	source: 'scoresaber' | 'beatleader';
} {
	const primary = extractPlatformIdentity(team?.captain);
	if (primary.allIds.length > 0) return primary;
	const firstMember =
		team?.members?.[0]?.teamMember ?? team?.members?.[0]?.user ?? team?.members?.[0] ?? null;
	return extractPlatformIdentity(firstMember);
}

function emptyTelemetry() {
	return {
		accuracy: 0,
		score: 0,
		combo: 0,
		notesMissed: 0,
		badCuts: 0,
		wallHits: 0,
		bombHits: 0
	};
}

/**
 * Resolves Side 1 (left/P1) and Side 2 (right/P2) from BOTH:
 * - BeatKhana! 2026 schema: `match.teams` array + `match.side1TeamGuid`
 * - Legacy schema: `match.sides.team1` / `match.sides.team2`
 */
export function resolveMatchSides(
	match: any,
	side1Override?: string | null
): {
	side1: ResolvedTeamSlot | null;
	side2: ResolvedTeamSlot | null;
} {
	if (!match) return { side1: null, side2: null };

	// 2026 schema: match.teams = [{ teamGuid, teamIndex, points, replaysRemaining, team: { ... } }, ...]
	if (Array.isArray(match.teams) && match.teams.length > 0) {
		const sorted = [...match.teams].sort(
			(a, b) => Number(a?.teamIndex ?? 0) - Number(b?.teamIndex ?? 0)
		);

		let first = sorted[0];
		let second = sorted[1] ?? null;

		const side1Guid = side1Override ?? match.side1TeamGuid;
		if (side1Guid && sorted.length >= 2) {
			const s1 = String(side1Guid);
			const matchIdx = sorted.findIndex(
				(t) => String(t?.teamGuid ?? t?.team?.guid ?? '') === s1
			);
			if (matchIdx === 1) {
				first = sorted[1];
				second = sorted[0];
			}
		}

		const toSlot = (entry: any): ResolvedTeamSlot | null => {
			if (!entry) return null;
			const team = entry.team ?? entry;
			const ident = extractPlatformIdentityFromTeam(team);
			return {
				teamGuid: String(entry.teamGuid ?? team?.guid ?? '') || null,
				team,
				points: typeof entry.points === 'number' ? entry.points : null,
				replaysRemaining:
					typeof entry.replaysRemaining === 'number' ? entry.replaysRemaining : null,
				userGuids: extractUserGuidsFromTeamObj(team),
				platformId: ident.id,
				platformIds: ident.allIds,
				platformSource: ident.source
			};
		};

		return { side1: toSlot(first), side2: toSlot(second) };
	}

	// Legacy fallback: match.sides.team1 / team2
	if (match.sides?.team1 || match.sides?.team2) {
		const toLegacy = (team: any, scoreKey: 'team1Score' | 'team2Score'): ResolvedTeamSlot | null => {
			if (!team) return null;
			const ident = extractPlatformIdentityFromTeam(team);
			return {
				teamGuid: team?.guid ? String(team.guid) : null,
				team,
				points:
					typeof match.results?.[scoreKey] === 'number' ? match.results[scoreKey] : null,
				replaysRemaining: null,
				userGuids: extractUserGuidsFromTeamObj(team),
				platformId: ident.id,
				platformIds: ident.allIds,
				platformSource: ident.source
			};
		};

		return {
			side1: toLegacy(match.sides.team1, 'team1Score'),
			side2: toLegacy(match.sides.team2, 'team2Score')
		};
	}

	return { side1: null, side2: null };
}

function getTeamDisplayName(team: any, fallback: string): string {
	if (!team) return fallback;
	if (team.isSolo) {
		return (
			team.captain?.preferredName ||
			team.captain?.username ||
			team.captain?.name ||
			team.name ||
			fallback
		);
	}
	return team.name || team.captain?.preferredName || team.captain?.username || fallback;
}

function getTeamAvatarUrl(team: any, fallback: string): string {
	if (!team) return fallback;
	if (team.isSolo) {
		return team.captain?.avatarUrl || team.imageUrl || fallback;
	}
	return team.imageUrl || team.captain?.avatarUrl || fallback;
}

function getTeamCountry(team: any, fallback: string): string {
	const c = team?.captain;
	return (
		(c?.ssCountry || c?.blCountry || c?.country || fallback || 'XX').toString().toUpperCase()
	);
}

/**
 * Detects whether the latest map in BeatKhana results has an active replay call
 * and computes the accuracy/score to beat.
 */
export function detectBeatKhanaReplay(match: any): ReplayDetection {
	const none: ReplayDetection = {
		isReplay: false,
		replaySide: null,
		toBeatAccuracy: 0,
		toBeatScore: 0
	};

	const rawScores: any[] = match?.results?.scores ?? [];
	if (!Array.isArray(rawScores) || rawScores.length === 0) return none;

	const { side1 } = resolveMatchSides(match);
	const t1Guids = side1?.userGuids ?? [];

	const scores = rawScores.map((s) => ({
		...s,
		epoch: new Date(s.createdAt).getTime(),
		mapKey: s.mapGuid || s.mapHashIfNotMap || 'unknown'
	}));

	const latestEpoch = Math.max(...scores.map((s) => s.epoch));
	const latestScore = scores.find((s) => s.epoch === latestEpoch);
	if (!latestScore) return none;

	const WINDOW_MS = 10_000;
	const nearby = scores.filter(
		(s) => s.mapKey === latestScore.mapKey && Math.abs(s.epoch - latestEpoch) <= WINDOW_MS
	);

	const replayCaller = nearby.find((s) => s.isCallingReplay);
	if (!replayCaller) return none;

	const callerGuid = String(replayCaller.user?.guid ?? replayCaller.userGuid ?? '');
	const callerIsT1 = t1Guids.includes(callerGuid);
	const replaySide: 'left' | 'right' = callerIsT1 ? 'left' : 'right';

	let t1Score = 0;
	let t2Score = 0;
	let t1AccSum = 0;
	let t1Count = 0;
	let t2AccSum = 0;
	let t2Count = 0;

	for (const s of nearby) {
		const uid = String(s.user?.guid ?? s.userGuid ?? '');
		const isT1 = t1Guids.includes(uid);
		const acc = Number(s.accuracy ?? 0);
		const normalizedAcc = acc > 0 && acc <= 1 ? acc * 100 : acc;
		if (isT1) {
			t1Score += Math.floor(Number(s.score ?? 0));
			t1AccSum += normalizedAcc;
			t1Count += 1;
		} else {
			t2Score += Math.floor(Number(s.score ?? 0));
			t2AccSum += normalizedAcc;
			t2Count += 1;
		}
	}

	const t1Higher = t1Score >= t2Score;
	return {
		isReplay: true,
		replaySide,
		toBeatScore: t1Higher ? t1Score : t2Score,
		toBeatAccuracy: t1Higher
			? t1Count > 0
				? t1AccSum / t1Count
				: 0
			: t2Count > 0
				? t2AccSum / t2Count
				: 0
	};
}

/**
 * Extracts completed per-map results from BeatKhana's match.results.scores
 * to feed our Map End and Match End scenes.
 */
export function buildPlayedResultsFromBeatKhana(match: any, poolMaps: PoolMap[]): PlayedMapResult[] {
	const rawScores: any[] = match?.results?.scores ?? [];
	if (!Array.isArray(rawScores) || rawScores.length === 0) return [];

	const { side1 } = resolveMatchSides(match);
	const t1Guids = side1?.userGuids ?? [];
	const grouped = new Map<string, any[]>();

	for (const s of rawScores) {
		const key = String(s.mapGuid || s.mapHashIfNotMap || 'unknown');
		if (!grouped.has(key)) grouped.set(key, []);
		grouped.get(key)!.push(s);
	}

	const results: PlayedMapResult[] = [];

	for (const [mapKey, entries] of grouped.entries()) {
		entries.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

		let lastT1: any = null;
		let lastT2: any = null;
		for (const s of entries) {
			const uid = String(s.user?.guid ?? s.userGuid ?? '');
			if (t1Guids.includes(uid)) lastT1 = s;
			else lastT2 = s;
		}

		if (!lastT1 && !lastT2) continue;

		const matchedMap = poolMaps.find(
			(m) => m.id === mapKey || m.hash.toLowerCase() === mapKey.toLowerCase()
		);

		const normAcc = (v: any) => {
			const n = Number(v ?? 0);
			return n > 0 && n <= 1 ? n * 100 : n;
		};

		const p1Acc = normAcc(lastT1?.accuracy);
		const p2Acc = normAcc(lastT2?.accuracy);
		const p1Score = Math.floor(Number(lastT1?.score ?? 0));
		const p2Score = Math.floor(Number(lastT2?.score ?? 0));
		const p1Misses = Number(lastT1?.misses ?? lastT1?.notesMissed ?? 0);
		const p2Misses = Number(lastT2?.misses ?? lastT2?.notesMissed ?? 0);
		const p1Bad = Number(lastT1?.badCuts ?? 0);
		const p2Bad = Number(lastT2?.badCuts ?? 0);

		let winner: PlayedMapResult['winner'] = null;
		if (p1Score > p2Score) winner = 'p1';
		else if (p2Score > p1Score) winner = 'p2';
		else if (p1Acc > p2Acc) winner = 'p1';
		else if (p2Acc > p1Acc) winner = 'p2';
		else winner = 'draw';

		const pickedBy =
			matchedMap?.status === 'tiebreaker'
				? 'tb'
				: matchedMap?.status === 'picked'
					? matchedMap.actionedBy
					: null;

		results.push({
			mapId: matchedMap?.id ?? mapKey,
			mapName: matchedMap?.songName ?? lastT1?.map?.name ?? lastT2?.map?.name ?? 'Unknown Map',
			songAuthorName: matchedMap?.songAuthorName ?? '',
			levelAuthorName: matchedMap?.levelAuthorName ?? '',
			difficulty: matchedMap?.difficulty ?? 'ExpertPlus',
			modifiers: matchedMap?.modifiers ? [...matchedMap.modifiers] : [],
			coverUrl: matchedMap?.coverUrl ?? '/saba-mark-white.png',
			key: matchedMap?.key ?? '—',
			pickedBy,
			p1: {
				accuracy: Math.round(p1Acc * 100) / 100,
				score: p1Score,
				misses: p1Misses,
				badCuts: p1Bad,
				fullCombo: p1Misses === 0 && p1Bad === 0 && p1Score > 0
			},
			p2: {
				accuracy: Math.round(p2Acc * 100) / 100,
				score: p2Score,
				misses: p2Misses,
				badCuts: p2Bad,
				fullCombo: p2Misses === 0 && p2Bad === 0 && p2Score > 0
			},
			winner
		});
	}

	return results;
}

function normalizeBkModifiers(raw: any): string[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.map((item) => {
			if (typeof item === 'string') return item.toUpperCase();
			if (item?.code) return String(item.code).toUpperCase();
			if (item?.shortName) return String(item.shortName).toUpperCase();
			return '';
		})
		.filter(Boolean);
}

/**
 * Merges a BeatKhana! OverlaySnapshot or MatchLiveDetail payload into OverlayState.
 * Returns platform IDs needing optional ScoreSaber/BeatLeader rank+PP enrichment.
 */
export function applyBeatKhanaOverlayToState(
	draft: OverlayState,
	bkPayload: any
): { p1EnrichQuery: string | null; p2EnrichQuery: string | null } {
	const match = bkPayload?.match ?? bkPayload?.detail?.match;
	if (!match) return { p1EnrichQuery: null, p2EnrichQuery: null };

	const side1Override =
		bkPayload?.detail?.operations?.side1TeamGuid ??
		bkPayload?.matchOperationsState?.side1TeamGuid ??
		match?.side1TeamGuid ??
		null;
	const { side1, side2 } = resolveMatchSides(match, side1Override);
	const team1Guid = side1?.teamGuid ?? null;
	const team2Guid = side2?.teamGuid ?? null;

	const incomingMatchGuid = match?.guid ? String(match.guid) : null;
	const isSameMatch =
		Boolean(incomingMatchGuid) && incomingMatchGuid === (draft.draftFlow.bkMatchGuid ?? null);
	if (!isSameMatch && incomingMatchGuid) {
		draft.draftFlow.bkMatchGuid = incomingMatchGuid;
		draft.draftFlow.bkFlowSignature = null;
		draft.draftFlow.bkMapActionCount = 0;
		draft.draftFlow.manualProtectsDone = false;
		draft.draftFlow.history = [];
	}

	const bkFlowRecord =
		bkPayload?.detail?.picksBansFlow ??
		bkPayload?.assignedPicksBansFlow ??
		bkPayload?.picksBansFlow ??
		match?.picksBansFlow ??
		null;

	// Round & Best-Of
	if (match.matchType) {
		draft.roundName = String(match.matchType);
	} else if (match.bracket?.name) {
		draft.roundName = String(match.bracket.name);
	}
	if (typeof match.maxScore === 'number' && match.maxScore > 0) {
		draft.bestOf = match.maxScore * 2 - 1;
	}

	let p1EnrichQuery: string | null = null;
	let p2EnrichQuery: string | null = null;

	// Player 1 (Side 1)
	if (side1?.team) {
		const prevName = draft.p1.name;
		const prevId = draft.p1.scoresaberId;
		const team = side1.team;
		const nextName = getTeamDisplayName(team, draft.p1.name);
		const changedPlayer =
			nextName.toLowerCase() !== prevName.toLowerCase() ||
			(side1.platformId !== null && side1.platformId !== prevId);

		draft.p1.name = nextName;
		draft.p1.avatarUrl = getTeamAvatarUrl(team, draft.p1.avatarUrl);
		draft.p1.country = getTeamCountry(team, draft.p1.country);
		if (typeof team.seed === 'number') draft.p1.seed = team.seed;
		if (side1.points !== null) {
			draft.p1.score = side1.points;
		} else if (typeof match.results?.team1Score === 'number') {
			draft.p1.score = match.results.team1Score;
		}

		if (side1.platformId) {
			draft.p1.scoresaberId = side1.platformId;
			draft.p1.platformIds = side1.platformIds;
			draft.p1.source = side1.platformSource;
		}

		if (changedPlayer) {
			// Clear stale placeholder rank/PP and telemetry until enriched from ScoreSaber/BeatLeader
			draft.p1.globalRank = 0;
			draft.p1.countryRank = 0;
			draft.p1.pp = 0;
			draft.gameplay.p1Telemetry = emptyTelemetry();
			p1EnrichQuery = side1.platformId || nextName;
		}
	}

	// Player 2 (Side 2)
	if (side2?.team) {
		const prevName = draft.p2.name;
		const prevId = draft.p2.scoresaberId;
		const team = side2.team;
		const nextName = getTeamDisplayName(team, draft.p2.name);
		const changedPlayer =
			nextName.toLowerCase() !== prevName.toLowerCase() ||
			(side2.platformId !== null && side2.platformId !== prevId);

		draft.p2.name = nextName;
		draft.p2.avatarUrl = getTeamAvatarUrl(team, draft.p2.avatarUrl);
		draft.p2.country = getTeamCountry(team, draft.p2.country);
		if (typeof team.seed === 'number') draft.p2.seed = team.seed;
		if (side2.points !== null) {
			draft.p2.score = side2.points;
		} else if (typeof match.results?.team2Score === 'number') {
			draft.p2.score = match.results.team2Score;
		}

		if (side2.platformId) {
			draft.p2.scoresaberId = side2.platformId;
			draft.p2.platformIds = side2.platformIds;
			draft.p2.source = side2.platformSource;
		}

		if (changedPlayer) {
			draft.p2.globalRank = 0;
			draft.p2.countryRank = 0;
			draft.p2.pp = 0;
			draft.gameplay.p2Telemetry = emptyTelemetry();
			p2EnrichQuery = side2.platformId || nextName;
		}
	}

	// Map Pool & Picks / Bans / Protects
	// BeatKhana 2026: match.mapPool.maps entries wrap the map in entry.map (sorted by entry.sequence)
	const rawPoolMaps: any[] = Array.isArray(match.mapPool?.maps) ? match.mapPool.maps : [];
	const bkPicksBans: any[] = Array.isArray(match.picksBans) ? match.picksBans : [];

	const isProtectAction = (pb: any) =>
		Boolean(pb?.isProtect) || String(pb?.actionType ?? '').toLowerCase().includes('protect');
	const isPickAction = (pb: any) =>
		Boolean(pb?.isPick) || String(pb?.actionType ?? '').toLowerCase() === 'mappick';
	const isBanAction = (pb: any) =>
		Boolean(pb?.isBan) || String(pb?.actionType ?? '').toLowerCase() === 'mapban';
	const isTbAction = (pb: any) =>
		Boolean(pb?.isTB) || String(pb?.actionType ?? '').toLowerCase().includes('tiebreaker');

	const resolveActor = (pb: any): PlayerSlot | null => {
		if (!pb) return null;
		const actorGuid = String(pb.actionerGuid ?? pb.actioner?.guid ?? '');
		if (team1Guid && actorGuid === team1Guid) return 'p1';
		if (team2Guid && actorGuid === team2Guid) return 'p2';
		return null;
	};

	const bkMapActions = bkPicksBans
		.filter((pb) => isPickAction(pb) || isBanAction(pb) || isTbAction(pb))
		.sort((a, b) => Number(a?.flowOrder ?? 0) - Number(b?.flowOrder ?? 0));

	if (rawPoolMaps.length > 0) {
		if (match.mapPool?.name) {
			draft.poolName = String(match.mapPool.name);
		}

		const sortedEntries = [...rawPoolMaps].sort(
			(a, b) => Number(a?.sequence ?? 0) - Number(b?.sequence ?? 0)
		);
		const prevById = new Map(draft.maps.map((m) => [m.id, m]));
		const prevByHash = new Map(draft.maps.map((m) => [m.hash.toUpperCase(), m]));

		const mapped: PoolMap[] = sortedEntries.map((entry, idx) => {
			// Unwrap BeatKhana 2026 join wrapper `{ guid, mapGuid, sequence, map: { ... } }` OR legacy flat object
			const m = entry?.map ?? entry;
			const mapGuid = String(entry?.mapGuid ?? m?.guid ?? entry?.guid ?? m?.hash ?? idx);
			const hash = String(m?.hash ?? '').toUpperCase();
			const existing = prevById.get(mapGuid) ?? (hash ? prevByHash.get(hash) : undefined);

			const actionsForMap = bkPicksBans.filter(
				(pb) =>
					String(pb?.mapGuid ?? pb?.map?.guid ?? '') === mapGuid ||
					(hash && String(pb?.map?.hash ?? '').toUpperCase() === hash)
			);

			const protectAction = actionsForMap.find(isProtectAction);
			const mainAction = actionsForMap.find((pb) => isPickAction(pb) || isBanAction(pb) || isTbAction(pb));

			let status: PoolMap['status'] = 'available';
			if (isTbAction(mainAction)) status = 'tiebreaker';
			else if (isPickAction(mainAction)) status = 'picked';
			else if (isBanAction(mainAction)) status = 'banned';

			const bsStats = m?.bsMapStats?.beatsaver;
			const bsMapStats = m?.bsMapStats?.bsmap;
			const nps = Number(
				m?.nps ?? bsStats?.nps ?? bsMapStats?.nps?.mapped ?? existing?.nps ?? 0
			);
			const duration = Number(m?.duration ?? bsStats?.duration ?? existing?.duration ?? 0);
			const bkMods = normalizeBkModifiers(m?.modifiers);

			return {
				id: mapGuid,
				hash,
				key: String(m?.key ?? existing?.key ?? '—'),
				songName: String(m?.name ?? existing?.songName ?? 'Unknown Map'),
				songSubName: String(m?.subName ?? existing?.songSubName ?? ''),
				songAuthorName: String(m?.artist ?? existing?.songAuthorName ?? ''),
				levelAuthorName: String(m?.mapper ?? existing?.levelAuthorName ?? ''),
				coverUrl: String(m?.imageUrl ?? existing?.coverUrl ?? '/saba-mark-white.png'),
				characteristic: String(m?.characteristic ?? existing?.characteristic ?? 'Standard'),
				difficulty: normalizeDiff(m?.difficulty),
				modifiers: bkMods.length > 0 ? bkMods : existing?.modifiers ? [...existing.modifiers] : [],
				bpm: Number(m?.bpm ?? existing?.bpm ?? 0),
				duration,
				njs: Number(m?.njs ?? bsStats?.njs ?? existing?.njs ?? 0),
				nps: Math.round(nps * 100) / 100,
				notes: Number(m?.notes ?? bsStats?.notes ?? existing?.notes ?? 0),
				stars: m?.stars ?? bsStats?.stars ?? existing?.stars ?? null,
				status,
				actionedBy: resolveActor(mainAction),
				pickOrder: isPickAction(mainAction) ? Number(mainAction?.flowOrder ?? null) : null,
				// Preserve manual operator protects across same-match updates when BeatKhana doesn't have protects
				protectedBy:
					resolveActor(protectAction) ?? (isSameMatch ? (existing?.protectedBy ?? null) : null),
				winner: existing?.winner ?? null,
				previewFile: existing?.previewFile ?? null
			};
		});

		const picked = mapped
			.filter((m) => m.status === 'picked')
			.sort((a, b) => (a.pickOrder ?? 99) - (b.pickOrder ?? 99));
		picked.forEach((m, i) => {
			m.pickOrder = i + 1;
		});

		draft.maps = mapped;
		// Keep active/preview map pointed at a real map in the new pool
		if (!mapped.some((m) => m.id === draft.activeMapId)) {
			const firstPicked = picked[0] ?? mapped[0];
			draft.activeMapId = firstPicked?.id ?? null;
			draft.preview.mapId = firstPicked?.id ?? null;
		}
	}

	// Import Match Flow from BeatKhana when assigned to the match, keeping leading manual protects
	const rawFlowParts = Array.isArray(bkFlowRecord?.picksBansFlow)
		? bkFlowRecord.picksBansFlow
		: null;
	if (rawFlowParts && rawFlowParts.length > 0) {
		const resolvedDynamicActors = bkMapActions.map((pb) => resolveActor(pb));
		const bkSteps = parseBeatKhanaFlowSteps(rawFlowParts, resolvedDynamicActors);
		if (bkSteps.length > 0) {
			const sig = `${bkFlowRecord?.guid ?? 'bk'}:${rawFlowParts.join(',')}`;
			if (draft.draftFlow.bkFlowSignature !== sig) {
				const leadingProtects: typeof draft.draftFlow.steps = [];
				for (const st of draft.draftFlow.steps) {
					if (st.action === 'protect') leadingProtects.push({ ...st });
					else break;
				}
				draft.draftFlow.steps = [...leadingProtects, ...bkSteps];
				draft.draftFlow.presetId = 'beatkhana';
				draft.draftFlow.flowName = bkFlowRecord?.flowName
					? `BeatKhana! · ${String(bkFlowRecord.flowName)}`
					: 'BeatKhana! Match Flow';
				draft.draftFlow.flipped = false;
				draft.draftFlow.bkFlowSignature = sig;
			} else if (draft.draftFlow.presetId === 'beatkhana') {
				let nonProtectIdx = 0;
				for (const st of draft.draftFlow.steps) {
					if (st.action === 'protect') continue;
					if (st.action !== 'tiebreaker' && st.actor === null) {
						const resolved = resolvedDynamicActors[nonProtectIdx] ?? null;
						if (resolved) st.actor = resolved;
					}
					nonProtectIdx += 1;
				}
			}
		}
	}

	draft.draftFlow.bkMapActionCount = bkMapActions.length;
	draft.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(draft.draftFlow, draft.maps);

	// Replay & Per-Map Scores
	const replay = detectBeatKhanaReplay(match);
	draft.gameplay.isReplay = replay.isReplay;
	draft.gameplay.replaySide = replay.replaySide;
	draft.gameplay.toBeatAccuracy = replay.toBeatAccuracy;
	draft.gameplay.toBeatScore = replay.toBeatScore;

	const playedResults = buildPlayedResultsFromBeatKhana(match, draft.maps);
	if (playedResults.length > 0) {
		draft.mapEnd.history = playedResults;
		draft.mapEnd.currentResult = playedResults[playedResults.length - 1];
		for (const res of playedResults) {
			const pm = draft.maps.find((m) => m.id === res.mapId);
			if (pm && (res.winner === 'p1' || res.winner === 'p2')) {
				pm.winner = res.winner;
			}
		}
	}

	return { p1EnrichQuery, p2EnrichQuery };
}
