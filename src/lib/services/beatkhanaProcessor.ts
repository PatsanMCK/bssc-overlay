import { computeSyncedFlowStepIndex, parseBeatKhanaFlowSteps } from '$lib/draftFlows';
import type {
	DiscordRollEntry,
	DiscordRollsLive,
	OverlayState,
	PlayedMapResult,
	PlayerInfo,
	PlayerSlot,
	PoolMap
} from '$lib/types';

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
	replaysUsed: number | null;
	userGuids: string[];
	platformId: string | null;
	platformIds: string[];
	platformSource: 'scoresaber' | 'beatleader';
	discordIds: string[];
	discordNames: string[];
}

export interface ResolveSidesContext {
	activePlayerGuids?: readonly string[];
	playerPlatformIds?: Record<string, unknown> | null;
	taPlayers?: readonly any[] | null;
}

export function normalizeDiff(raw: string | number | undefined): PoolMap['difficulty'] {
	if (typeof raw === 'number') {
		const byNum: PoolMap['difficulty'][] = ['Easy', 'Normal', 'Hard', 'Expert', 'ExpertPlus'];
		return byNum[raw] ?? 'ExpertPlus';
	}
	const lower = String(raw ?? 'expertplus')
		.toLowerCase()
		.replace(/[^a-z+]/g, '');
	if (lower === 'easy') return 'Easy';
	if (lower === 'normal') return 'Normal';
	if (lower === 'hard') return 'Hard';
	if (lower === 'expert') return 'Expert';
	if (lower === 'expert+' || lower === 'expertplus') return 'ExpertPlus';
	return 'ExpertPlus';
}

export function parseMatchStartTimeMs(raw: unknown): number | null {
	if (raw === null || raw === undefined || raw === '') return null;
	if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
		return raw < 1e12 ? raw * 1000 : raw;
	}
	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (!trimmed) return null;
		if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
			const num = Number(trimmed);
			return Number.isFinite(num) && num > 0 ? (num < 1e12 ? num * 1000 : num) : null;
		}
		const parsed = Date.parse(trimmed);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
	}
	return null;
}

function extractUserObjsFromTeam(team: any): any[] {
	const users: any[] = [];
	if (team?.captain) users.push(team.captain);
	if (Array.isArray(team?.members)) {
		for (const m of team.members) {
			const u = m?.teamMember ?? m?.user ?? m;
			if (u) users.push(u);
		}
	}
	return users;
}

function extractUserGuidsFromTeamObj(team: any): string[] {
	const guids: string[] = [];
	for (const u of extractUserObjsFromTeam(team)) {
		if (u?.guid) guids.push(String(u.guid));
	}
	return [...new Set(guids)];
}

function extractDiscordIdentityFromTeam(team: any): {
	discordIds: string[];
	discordNames: string[];
} {
	const ids: string[] = [];
	const names: string[] = [];
	for (const u of extractUserObjsFromTeam(team)) {
		for (const rawId of [u?.discordId, u?.discord_id, u?.discord?.id]) {
			const s = rawId != null ? String(rawId).trim() : '';
			if (/^\d{15,22}$/.test(s) && !ids.includes(s)) {
				ids.push(s);
			}
		}
		for (const rawName of [
			u?.discordUsername,
			u?.discord?.username,
			u?.username,
			u?.preferredName,
			u?.name
		]) {
			const s = rawName != null ? String(rawName).trim() : '';
			if (s && !names.includes(s)) {
				names.push(s);
			}
		}
	}
	return { discordIds: ids, discordNames: names };
}

function extractPlatformIdentity(user: any): {
	id: string | null;
	allIds: string[];
	source: 'scoresaber' | 'beatleader';
} {
	if (!user) return { id: null, allIds: [], source: 'scoresaber' };

	const rawCandidates = [
		user.scoresaberId,
		user.ssSteamId,
		user.ssOculusPCId,
		user.ssQuestId,
		user.beatleaderId,
		user.blSteamId,
		user.blOculusPCId,
		user.blQuestId,
		...(Array.isArray(user.platformIds) ? user.platformIds : [])
	]
		.map((v) => (v != null ? String(v).trim() : ''))
		.filter((v) => /^\d+$/.test(v));

	const allIds = [...new Set(rawCandidates)];

	// ScoreSaber priority (matching user preference)
	const ssId =
		user.scoresaberId ||
		user.ssSteamId ||
		user.ssOculusPCId ||
		user.ssQuestId ||
		null;
	if (ssId && /^\d+$/.test(String(ssId).trim())) {
		return { id: String(ssId).trim(), allIds, source: 'scoresaber' };
	}

	// BeatLeader fallback
	const blId =
		user.beatleaderId ||
		user.blSteamId ||
		user.blOculusPCId ||
		user.blQuestId ||
		null;
	if (blId && /^\d+$/.test(String(blId).trim())) {
		return { id: String(blId).trim(), allIds, source: 'beatleader' };
	}

	return { id: allIds[0] ?? null, allIds, source: 'scoresaber' };
}

function extractPlatformIdentityFromTeam(
	team: any,
	userGuids: string[],
	ctx?: ResolveSidesContext
): {
	id: string | null;
	allIds: string[];
	source: 'scoresaber' | 'beatleader';
} {
	const users = extractUserObjsFromTeam(team);
	const activeSet = new Set((ctx?.activePlayerGuids ?? []).map(String));

	// Prioritize currently active playing member(s), then captain, then remaining roster members
	const orderedUsers = [
		...users.filter((u) => u?.guid && activeSet.has(String(u.guid))),
		...users.filter((u) => !u?.guid || !activeSet.has(String(u.guid)))
	];

	// Collect live TA platform IDs connected for this team's players (authoritative for TA replay streams)
	const liveTaIds: string[] = [];
	const pushNumeric = (val: unknown) => {
		const trimmed = val != null ? String(val).trim() : '';
		if (/^\d+$/.test(trimmed) && !liveTaIds.includes(trimmed)) {
			liveTaIds.push(trimmed);
		}
	};

	// Order live TA IDs with active players first
	const orderedGuids = [
		...userGuids.filter((g) => activeSet.has(g)),
		...userGuids.filter((g) => !activeSet.has(g))
	];

	if (ctx?.playerPlatformIds && typeof ctx.playerPlatformIds === 'object') {
		for (const g of orderedGuids) {
			pushNumeric((ctx.playerPlatformIds as Record<string, unknown>)[g]);
		}
	}
	if (Array.isArray(ctx?.taPlayers)) {
		for (const g of orderedGuids) {
			const p = ctx.taPlayers.find(
				(entry) => String(entry?.userGuid ?? entry?.guid ?? '') === g
			);
			if (p?.platformId) pushNumeric(p.platformId);
		}
	}

	let primaryId: string | null = liveTaIds[0] ?? null;
	let primarySource: 'scoresaber' | 'beatleader' = 'scoresaber';
	const mergedIds: string[] = [...liveTaIds];

	for (const u of orderedUsers) {
		const ident = extractPlatformIdentity(u);
		if (!primaryId && ident.id) {
			primaryId = ident.id;
			primarySource = ident.source;
		} else if (primaryId && ident.allIds.includes(primaryId)) {
			primarySource = ident.source;
		}
		for (const cid of ident.allIds) {
			if (!mergedIds.includes(cid)) mergedIds.push(cid);
		}
	}

	return {
		id: primaryId ?? mergedIds[0] ?? null,
		allIds: mergedIds,
		source: primarySource
	};
}

export function emptyTelemetry() {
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
 * Extracts the chosen Side 1 (Team 1) team GUID from BeatKhana! 2026 payloads.
 * BeatKhana stores this either on `operations.side1TeamGuid` / `match.side1TeamGuid`
 * or as a completed `decideTeams` entry in `match.picksBans` (`actionerGuid` / `actioner.guid`).
 */
export function extractSide1TeamGuid(match: any, operations?: any): string | null {
	const direct = operations?.side1TeamGuid ?? match?.side1TeamGuid ?? null;
	if (direct) return String(direct);

	const rawPicksBans: any[] = Array.isArray(match?.picksBans) ? match.picksBans : [];
	const decideActions = rawPicksBans
		.filter((pb) => !pb?.isPending && String(pb?.actionType ?? '').toLowerCase() === 'decideteams')
		.sort((a, b) => Number(a?.flowOrder ?? 0) - Number(b?.flowOrder ?? 0));
	const latest = decideActions[decideActions.length - 1];
	const fromDecide =
		latest?.side1TeamGuid ??
		latest?.teamGuid ??
		latest?.actionerGuid ??
		latest?.team?.guid ??
		latest?.actioner?.guid ??
		null;
	return fromDecide ? String(fromDecide) : null;
}

/**
 * Resolves Side 1 (left/P1) and Side 2 (right/P2) from BOTH:
 * - BeatKhana! 2026 schema: `match.teams` array + `match.side1TeamGuid` / `decideTeams`
 * - Legacy schema: `match.sides.team1` / `match.sides.team2`
 */
export function resolveMatchSides(
	match: any,
	side1Override?: string | null,
	ctx?: ResolveSidesContext
): {
	side1: ResolvedTeamSlot | null;
	side2: ResolvedTeamSlot | null;
	swapped: boolean;
} {
	if (!match) return { side1: null, side2: null, swapped: false };

	const side1Guid = side1Override ?? extractSide1TeamGuid(match);

	const buildSlot = (
		team: any,
		teamGuid: string | null,
		points: number | null,
		replaysRemaining: number | null = null,
		replaysUsed: number | null = null
	): ResolvedTeamSlot | null => {
		if (!team) return null;
		const userGuids = extractUserGuidsFromTeamObj(team);
		const ident = extractPlatformIdentityFromTeam(team, userGuids, ctx);
		const discordIdent = extractDiscordIdentityFromTeam(team);
		return {
			teamGuid,
			team,
			points,
			replaysRemaining,
			replaysUsed,
			userGuids,
			platformId: ident.id,
			platformIds: ident.allIds,
			platformSource: ident.source,
			discordIds: discordIdent.discordIds,
			discordNames: discordIdent.discordNames
		};
	};

	// 2026 schema: match.teams = [{ teamGuid, teamIndex, points, replaysRemaining, team: { ... } }, ...]
	if (Array.isArray(match.teams) && match.teams.length > 0) {
		const sorted = [...match.teams].sort(
			(a, b) => Number(a?.teamIndex ?? 0) - Number(b?.teamIndex ?? 0)
		);

		let first = sorted[0];
		let second = sorted[1] ?? null;
		let swapped = false;

		if (side1Guid && sorted.length >= 2) {
			const s1 = String(side1Guid);
			const matchIdx = sorted.findIndex(
				(t) => String(t?.teamGuid ?? t?.team?.guid ?? '') === s1
			);
			if (matchIdx === 1) {
				first = sorted[1];
				second = sorted[0];
				swapped = true;
			}
		}

		const toSlot = (entry: any, fallbackScoreKey: 'team1Score' | 'team2Score') =>
			entry
				? buildSlot(
						entry.team ?? entry,
						String(entry.teamGuid ?? entry.team?.guid ?? entry.guid ?? '') || null,
						typeof entry.points === 'number'
							? entry.points
							: typeof match.results?.[fallbackScoreKey] === 'number'
								? match.results[fallbackScoreKey]
								: null,
						typeof entry.replaysRemaining === 'number' && Number.isFinite(entry.replaysRemaining)
							? Math.max(0, Math.floor(entry.replaysRemaining))
							: null,
						typeof entry.replaysUsed === 'number' && Number.isFinite(entry.replaysUsed)
							? Math.max(0, Math.floor(entry.replaysUsed))
							: null
					)
				: null;

		return {
			side1: toSlot(first, swapped ? 'team2Score' : 'team1Score'),
			side2: toSlot(second, swapped ? 'team1Score' : 'team2Score'),
			swapped
		};
	}

	// Legacy fallback: match.sides.team1 / team2
	if (match.sides?.team1 || match.sides?.team2) {
		let t1 = match.sides.team1;
		let t2 = match.sides.team2;
		let swapped = false;
		if (side1Guid && t2?.guid && String(t2.guid) === String(side1Guid)) {
			t1 = match.sides.team2;
			t2 = match.sides.team1;
			swapped = true;
		}

		const toLegacy = (team: any, scoreKey: 'team1Score' | 'team2Score') =>
			buildSlot(
				team,
				team?.guid ? String(team.guid) : null,
				typeof match.results?.[scoreKey] === 'number' ? match.results[scoreKey] : null
			);

		return {
			side1: toLegacy(t1, swapped ? 'team2Score' : 'team1Score'),
			side2: toLegacy(t2, swapped ? 'team1Score' : 'team2Score'),
			swapped
		};
	}

	return { side1: null, side2: null, swapped: false };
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

function safeEpoch(raw: unknown, fallback = 0): number {
	if (!raw) return fallback;
	const ms = new Date(String(raw)).getTime();
	return Number.isFinite(ms) ? ms : fallback;
}

function resolveScoreSlot(
	scoreEntry: any,
	side1: ResolvedTeamSlot | null,
	side2: ResolvedTeamSlot | null
): PlayerSlot | null {
	const teamGuid = String(scoreEntry?.teamGuid ?? scoreEntry?.team?.guid ?? '');
	if (teamGuid) {
		if (side1?.teamGuid && teamGuid === side1.teamGuid) return 'p1';
		if (side2?.teamGuid && teamGuid === side2.teamGuid) return 'p2';
	}
	const uid = String(scoreEntry?.user?.guid ?? scoreEntry?.userGuid ?? '');
	if (uid) {
		if (side1?.userGuids.includes(uid)) return 'p1';
		if (side2?.userGuids.includes(uid)) return 'p2';
	}
	return null;
}

function groupScoreRounds(entries: any[], windowMs = 10_000): any[][] {
	const sorted = [...entries].sort(
		(a, b) => safeEpoch(a?.createdAt ?? a?.submittedAt) - safeEpoch(b?.createdAt ?? b?.submittedAt)
	);
	const rounds: any[][] = [];
	for (const s of sorted) {
		const ep = safeEpoch(s?.createdAt ?? s?.submittedAt);
		const lastRound = rounds[rounds.length - 1];
		if (!lastRound) {
			rounds.push([s]);
			continue;
		}
		const lastEp = safeEpoch(
			lastRound[lastRound.length - 1]?.createdAt ?? lastRound[lastRound.length - 1]?.submittedAt
		);
		if (Math.abs(ep - lastEp) <= windowMs) {
			lastRound.push(s);
		} else {
			rounds.push([s]);
		}
	}
	return rounds;
}

/**
 * Detects whether the latest map in BeatKhana results has an active replay call
 * and computes the accuracy/score to beat.
 */
export function detectBeatKhanaReplay(
	match: any,
	side1Override?: string | null,
	swapSides = false,
	preResolved?: ReturnType<typeof resolveMatchSides>
): ReplayDetection {
	const none: ReplayDetection = {
		isReplay: false,
		replaySide: null,
		toBeatAccuracy: 0,
		toBeatScore: 0
	};

	const rawScores: any[] = match?.results?.scores ?? match?.scores ?? [];
	if (!Array.isArray(rawScores) || rawScores.length === 0) return none;

	const resolved = preResolved ?? resolveMatchSides(match, side1Override);
	const side1 = swapSides ? resolved.side2 : resolved.side1;
	const side2 = swapSides ? resolved.side1 : resolved.side2;

	const scores = rawScores.map((s, idx) => ({
		...s,
		epoch: safeEpoch(s?.createdAt ?? s?.submittedAt, idx + 1),
		mapKey: String(s?.mapGuid || s?.mapHashIfNotMap || s?.mapHash || 'unknown')
	}));

	let latestScore = scores[0];
	for (const s of scores) {
		if (s.epoch >= latestScore.epoch) latestScore = s;
	}
	if (!latestScore) return none;

	const mapEntries = scores.filter((s) => s.mapKey === latestScore.mapKey);
	const rounds = groupScoreRounds(mapEntries);
	const latestRound = rounds[rounds.length - 1];
	if (!latestRound || latestRound.length === 0) return none;

	// Replay is only pending if the LATEST round on this map called a replay
	const replayCaller = latestRound.find((s) => Boolean(s?.isCallingReplay));
	if (!replayCaller) return none;

	const callerSlot = resolveScoreSlot(replayCaller, side1, side2);
	if (!callerSlot) return none;
	const replaySide: 'left' | 'right' = callerSlot === 'p1' ? 'left' : 'right';

	let t1Score = 0;
	let t2Score = 0;
	let t1AccSum = 0;
	let t1Count = 0;
	let t2AccSum = 0;
	let t2Count = 0;

	for (const s of latestRound) {
		const slot = resolveScoreSlot(s, side1, side2);
		if (!slot) continue;
		const acc = Number(s?.accuracy ?? 0);
		const normalizedAcc = acc > 0 && acc <= 1 ? acc * 100 : acc;
		if (slot === 'p1') {
			t1Score += Math.floor(Number(s?.score ?? 0));
			t1AccSum += normalizedAcc;
			t1Count += 1;
		} else {
			t2Score += Math.floor(Number(s?.score ?? 0));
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
export function buildPlayedResultsFromBeatKhana(
	match: any,
	poolMaps: PoolMap[],
	side1Override?: string | null,
	swapSides = false,
	preResolved?: ReturnType<typeof resolveMatchSides>
): PlayedMapResult[] {
	const rawScores: any[] = match?.results?.scores ?? match?.scores ?? [];
	if (!Array.isArray(rawScores) || rawScores.length === 0) return [];

	const resolved = preResolved ?? resolveMatchSides(match, side1Override);
	const side1 = swapSides ? resolved.side2 : resolved.side1;
	const side2 = swapSides ? resolved.side1 : resolved.side2;
	const grouped = new Map<string, any[]>();

	for (const s of rawScores) {
		const key = String(s?.mapGuid || s?.mapHashIfNotMap || s?.mapHash || 'unknown');
		if (!grouped.has(key)) grouped.set(key, []);
		grouped.get(key)!.push(s);
	}

	const resultsWithEpoch: { epoch: number; result: PlayedMapResult }[] = [];

	for (const [mapKey, entries] of grouped.entries()) {
		const rounds = groupScoreRounds(entries);
		// Find the latest round that actually counted (ignore replay-called rounds and isCounted === false)
		let countedRound: any[] | null = null;
		for (let i = rounds.length - 1; i >= 0; i--) {
			const r = rounds[i];
			if (r.some((s) => Boolean(s?.isCallingReplay))) continue;
			const valid = r.filter((s) => s?.isCounted !== false);
			if (valid.length > 0) {
				countedRound = valid;
				break;
			}
		}
		if (!countedRound) continue;

		// Deduplicate per-user within the counted round (keep latest per user) and aggregate per side
		const latestByPlayer = new Map<string, { slot: PlayerSlot; entry: any }>();
		let anonSeq = 0;
		for (const s of countedRound) {
			const slot = resolveScoreSlot(s, side1, side2);
			if (!slot) continue;
			const uid = String(s?.user?.guid ?? s?.userGuid ?? `${slot}-${anonSeq++}`);
			latestByPlayer.set(`${slot}:${uid}`, { slot, entry: s });
		}

		const t1Entries = [...latestByPlayer.values()]
			.filter((x) => x.slot === 'p1')
			.map((x) => x.entry);
		const t2Entries = [...latestByPlayer.values()]
			.filter((x) => x.slot === 'p2')
			.map((x) => x.entry);

		if (t1Entries.length === 0 && t2Entries.length === 0) continue;

		const matchedMap = poolMaps.find(
			(m) => m.id === mapKey || (m.hash && m.hash.toLowerCase() === mapKey.toLowerCase())
		);

		const normAcc = (v: any) => {
			const n = Number(v ?? 0);
			return n > 0 && n <= 1 ? n * 100 : n;
		};

		const aggSide = (list: any[]) => {
			if (list.length === 0) {
				return { acc: 0, score: 0, misses: 0, badCuts: 0 };
			}
			const score = list.reduce((sum, s) => sum + Math.floor(Number(s?.score ?? 0)), 0);
			const acc = list.reduce((sum, s) => sum + normAcc(s?.accuracy), 0) / list.length;
			const misses = list.reduce(
				(sum, s) => sum + Number(s?.misses ?? s?.notesMissed ?? 0),
				0
			);
			const badCuts = list.reduce((sum, s) => sum + Number(s?.badCuts ?? 0), 0);
			return { acc, score, misses, badCuts };
		};

		const p1Agg = aggSide(t1Entries);
		const p2Agg = aggSide(t2Entries);

		let winner: PlayedMapResult['winner'] = null;
		if (p1Agg.score > p2Agg.score) winner = 'p1';
		else if (p2Agg.score > p1Agg.score) winner = 'p2';
		else if (p1Agg.acc > p2Agg.acc) winner = 'p1';
		else if (p2Agg.acc > p1Agg.acc) winner = 'p2';
		else winner = 'draw';

		const pickedBy =
			matchedMap?.status === 'tiebreaker'
				? 'tb'
				: matchedMap?.status === 'picked'
					? matchedMap.actionedBy
					: null;

		const refEntry = t1Entries[t1Entries.length - 1] ?? t2Entries[t2Entries.length - 1];
		const roundEpoch = safeEpoch(refEntry?.createdAt ?? refEntry?.submittedAt, resultsWithEpoch.length);

		resultsWithEpoch.push({
			epoch: roundEpoch,
			result: {
				mapId: matchedMap?.id ?? mapKey,
				mapName: matchedMap?.songName ?? refEntry?.map?.name ?? 'Unknown Map',
				songAuthorName: matchedMap?.songAuthorName ?? '',
				levelAuthorName: matchedMap?.levelAuthorName ?? '',
				difficulty: matchedMap?.difficulty ?? 'ExpertPlus',
				modifiers: matchedMap?.modifiers ? [...matchedMap.modifiers] : [],
				coverUrl: matchedMap?.coverUrl ?? '/saba-mark-white.png',
				key: matchedMap?.key ?? '—',
				pickedBy,
				p1: {
					accuracy: Math.round(p1Agg.acc * 100) / 100,
					score: p1Agg.score,
					misses: p1Agg.misses,
					badCuts: p1Agg.badCuts,
					fullCombo: p1Agg.misses === 0 && p1Agg.badCuts === 0 && p1Agg.score > 0
				},
				p2: {
					accuracy: Math.round(p2Agg.acc * 100) / 100,
					score: p2Agg.score,
					misses: p2Agg.misses,
					badCuts: p2Agg.badCuts,
					fullCombo: p2Agg.misses === 0 && p2Agg.badCuts === 0 && p2Agg.score > 0
				},
				winner
			}
		});
	}

	resultsWithEpoch.sort((a, b) => a.epoch - b.epoch);
	return resultsWithEpoch.map((r) => r.result);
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

export const DEFAULT_FALLBACK_AVATAR = '/saba-mark-white.png';

function createBlankResultForMap(map: PoolMap | undefined): PlayedMapResult {
	return {
		mapId: map?.id ?? 'none',
		mapName: map?.songName ?? 'Unknown Map',
		songAuthorName: map?.songAuthorName ?? '',
		levelAuthorName: map?.levelAuthorName ?? '',
		difficulty: map?.difficulty ?? 'ExpertPlus',
		modifiers: map?.modifiers ? [...map.modifiers] : [],
		coverUrl: map?.coverUrl ?? DEFAULT_FALLBACK_AVATAR,
		key: map?.key ?? '—',
		pickedBy:
			map?.status === 'tiebreaker'
				? 'tb'
				: map?.status === 'picked'
					? map.actionedBy
					: null,
		p1: { accuracy: 0, score: 0, misses: 0, badCuts: 0, fullCombo: false },
		p2: { accuracy: 0, score: 0, misses: 0, badCuts: 0, fullCombo: false },
		winner: null
	};
}

function normDiscordName(raw: unknown): string {
	return String(raw ?? '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
}

function resolveRollForPlayer(
	player: PlayerInfo,
	fallbackSlot: PlayerSlot,
	otherName: string,
	rolls?: DiscordRollsLive | null
): number | null {
	if (!rolls) return null;
	const entries: DiscordRollEntry[] = [];
	if (rolls.p1Roll) entries.push(rolls.p1Roll);
	if (rolls.p2Roll) entries.push(rolls.p2Roll);
	if (Array.isArray(rolls.unmatched)) entries.push(...rolls.unmatched);
	if (entries.length === 0) return null;

	const ids = new Set(player.discordIds ?? []);
	const pNameNorm = normDiscordName(player.name);
	const pNameRaw = String(player.name || '').trim().toLowerCase();
	const oNameNorm = normDiscordName(otherName);
	const oNameRaw = String(otherName || '').trim().toLowerCase();
	const names = new Set(
		[player.name, ...(player.discordNames ?? [])].map(normDiscordName).filter(Boolean)
	);

	for (const e of entries) {
		if (e.userId && ids.has(e.userId)) return e.value;
	}
	for (const e of entries) {
		if (!e.assignedPlayerName) continue;
		const aNorm = normDiscordName(e.assignedPlayerName);
		const aRaw = e.assignedPlayerName.trim().toLowerCase();
		if ((pNameNorm && aNorm === pNameNorm) || (!pNameNorm && pNameRaw && aRaw === pNameRaw)) {
			return e.value;
		}
	}
	for (const e of entries) {
		const d = normDiscordName(e.displayName);
		const u = normDiscordName(e.username);
		if ((d && names.has(d)) || (u && names.has(u))) return e.value;
	}

	const slotEntry = fallbackSlot === 'p1' ? rolls.p1Roll : rolls.p2Roll;
	if (slotEntry) {
		const aNorm = slotEntry.assignedPlayerName ? normDiscordName(slotEntry.assignedPlayerName) : '';
		const aRaw = slotEntry.assignedPlayerName
			? slotEntry.assignedPlayerName.trim().toLowerCase()
			: '';
		const assignedToOther =
			Boolean(slotEntry.assignedPlayerName) &&
			((Boolean(oNameNorm) && aNorm === oNameNorm) ||
				(!oNameNorm && Boolean(oNameRaw) && aRaw === oNameRaw));
		if (!assignedToOther) return slotEntry.value;
	}
	return null;
}

/**
 * Merges a BeatKhana! OverlaySnapshot or MatchLiveDetail payload into OverlayState.
 * Returns platform IDs needing optional ScoreSaber/BeatLeader rank+PP enrichment.
 */
export function applyBeatKhanaOverlayToState(
	draft: OverlayState,
	bkPayload: any,
	discordRolls?: DiscordRollsLive | null
): { p1EnrichQuery: string | null; p2EnrichQuery: string | null } {
	const match = bkPayload?.match ?? bkPayload?.detail?.match;
	if (!match) return { p1EnrichQuery: null, p2EnrichQuery: null };

	const operations =
		bkPayload?.detail?.operations ?? bkPayload?.matchOperationsState ?? null;
	const taState =
		bkPayload?.detail?.tournamentAssistant ?? bkPayload?.tournamentAssistant ?? null;
	const bkNotice = bkPayload?.notice ?? bkPayload?.detail?.notice ?? null;
	const bkSettings = bkPayload?.detail?.settings ?? bkPayload?.settings ?? match?.settings ?? null;
	const configuredMaxReplays =
		typeof bkSettings?.replaysPerMatch === 'number' && bkSettings.replaysPerMatch > 0
			? Math.floor(bkSettings.replaysPerMatch)
			: typeof match?.replaysPerMatch === 'number' && match.replaysPerMatch > 0
				? Math.floor(match.replaysPerMatch)
				: null;

	const side1Override = extractSide1TeamGuid(match, operations);
	const incomingSide1Guid = side1Override ? String(side1Override) : null;
	const rawPicksBansForDecide: any[] = Array.isArray(match.picksBans) ? match.picksBans : [];
	const decideTeamsCount = rawPicksBansForDecide.filter(
		(pb) => !pb?.isPending && String(pb?.actionType ?? '').toLowerCase() === 'decideteams'
	).length;
	const sidesCtx: ResolveSidesContext = {
		activePlayerGuids: Array.isArray(operations?.activePlayerGuids)
			? operations.activePlayerGuids
			: undefined,
		playerPlatformIds: operations?.playerPlatformIds ?? null,
		taPlayers: Array.isArray(taState?.players) ? taState.players : null
	};

	const resolved = resolveMatchSides(match, side1Override, sidesCtx);
	const prevActiveMapId = draft.activeMapId;
	const incomingMatchGuid = match?.guid ? String(match.guid) : null;
	const isSameMatch =
		Boolean(incomingMatchGuid) && incomingMatchGuid === (draft.draftFlow.bkMatchGuid ?? null);
	if (!isSameMatch && incomingMatchGuid) {
		draft.beatkhana.swapSides = false;
		draft.draftFlow.bkMatchGuid = incomingMatchGuid;
		draft.draftFlow.bkFlowSignature = null;
		draft.draftFlow.bkMapActionCount = 0;
		draft.draftFlow.bkSide1TeamGuid = incomingSide1Guid;
		draft.draftFlow.bkDecideTeamsCount = decideTeamsCount;
		draft.draftFlow.bkReplaySignature = null;
		draft.draftFlow.bkTimeoutGuid = null;
		draft.draftFlow.manualProtectsDone = false;
		draft.draftFlow.awaitingMapPlay = false;
		draft.draftFlow.history = [];
		draft.lastDraftEvent = null;
		draft.lastSideSelectEvent = null;
		draft.lastReplayCallEvent = null;
		if (draft.breakTimeout.source === 'beatkhana') {
			draft.breakTimeout.active = false;
			draft.breakTimeout.guid = null;
			draft.breakTimeout.endsAtMs = null;
		}
		draft.gameplay.p1Telemetry = emptyTelemetry();
		draft.gameplay.p2Telemetry = emptyTelemetry();
	}

	const prevSide1Guid = draft.draftFlow.bkSide1TeamGuid ?? null;
	const prevDecideCount = draft.draftFlow.bkDecideTeamsCount ?? 0;
	const sideChanged = isSameMatch && incomingSide1Guid !== prevSide1Guid;
	const decideAdded = isSameMatch && decideTeamsCount > prevDecideCount;

	// When BeatKhana records a fresh Team 1 selection, clear any prior manual swap so Team 1 is always on the left (P1)
	if ((sideChanged || decideAdded) && incomingSide1Guid) {
		draft.beatkhana.swapSides = false;
		if (draft.draftFlow.presetId === 'beatkhana') {
			draft.draftFlow.flipped = false;
		}
	}

	const swapSides = Boolean(draft.beatkhana.swapSides);
	const side1 = swapSides ? resolved.side2 : resolved.side1;
	const side2 = swapSides ? resolved.side1 : resolved.side2;
	const team1Guid = side1?.teamGuid ?? null;
	const team2Guid = side2?.teamGuid ?? null;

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
	const scheduledMs = parseMatchStartTimeMs(match?.scheduledTime ?? match?.startTime ?? null);
	if (scheduledMs !== null) {
		draft.waiting.countdown.scheduledMatchTimeMs = scheduledMs;
	} else if (!isSameMatch) {
		draft.waiting.countdown.scheduledMatchTimeMs = null;
	}

	const syncPlayerSlot = (
		slot: 'p1' | 'p2',
		side: ResolvedTeamSlot | null,
		defaultSeed: number,
		fallbackName: string
	): string | null => {
		if (!side?.team) return null;
		const player = draft[slot];
		const prevName = player.name;
		const prevId = player.scoresaberId;
		const team = side.team;
		const nextName = getTeamDisplayName(team, isSameMatch ? prevName : fallbackName);
		const changedPlayer =
			!isSameMatch ||
			nextName.toLowerCase() !== prevName.toLowerCase() ||
			(side.platformId !== null && side.platformId !== prevId);

		player.name = nextName;
		const teamAvatar = getTeamAvatarUrl(team, '');
		if (teamAvatar) player.avatarUrl = teamAvatar;
		else if (changedPlayer) player.avatarUrl = DEFAULT_FALLBACK_AVATAR;

		player.country = getTeamCountry(team, changedPlayer ? 'XX' : player.country);
		if (typeof team.seed === 'number') player.seed = team.seed;
		else if (!isSameMatch) player.seed = defaultSeed;

		if (side.points !== null) player.score = side.points;
		else if (!isSameMatch) player.score = 0;

		if (side.replaysRemaining !== null) {
			player.replaysRemaining = side.replaysRemaining;
			if (side.replaysUsed !== null) {
				player.replaysMax = Math.max(1, side.replaysRemaining + side.replaysUsed);
			} else if (configuredMaxReplays !== null) {
				player.replaysMax = Math.max(configuredMaxReplays, side.replaysRemaining);
			} else {
				player.replaysMax = Math.max(player.replaysMax || 1, side.replaysRemaining);
			}
		} else if (!isSameMatch) {
			const fallbackMax = configuredMaxReplays ?? Math.max(1, player.replaysMax || 1);
			player.replaysMax = fallbackMax;
			player.replaysRemaining = fallbackMax;
		}

		player.discordIds = side.discordIds;
		player.discordNames = side.discordNames;

		if (side.platformId) {
			player.scoresaberId = side.platformId;
			player.platformIds = side.platformIds;
			player.source = side.platformSource;
		} else if (changedPlayer) {
			player.scoresaberId = '';
			player.platformIds = [];
		}

		if (!changedPlayer) return null;
		player.globalRank = 0;
		player.countryRank = 0;
		player.pp = 0;
		draft.gameplay[slot === 'p1' ? 'p1Telemetry' : 'p2Telemetry'] = emptyTelemetry();
		return side.platformId || nextName;
	};

	const p1EnrichQuery = syncPlayerSlot('p1', side1, 1, 'Player 1');
	const p2EnrichQuery = syncPlayerSlot('p2', side2, 2, 'Player 2');

	if (isSameMatch) {
		if (sideChanged || decideAdded) {
			draft.draftFlow.bkSide1TeamGuid = incomingSide1Guid;
			draft.draftFlow.bkDecideTeamsCount = decideTeamsCount;
			if (incomingSide1Guid && draft.p1.name && draft.p2.name) {
				const chosenSlot: PlayerSlot = swapSides ? 'p2' : 'p1';
				const p1Roll = resolveRollForPlayer(draft.p1, 'p1', draft.p2.name, discordRolls);
				const p2Roll = resolveRollForPlayer(draft.p2, 'p2', draft.p1.name, discordRolls);
				const rollWinnerSlot: PlayerSlot | null =
					p1Roll !== null && p2Roll !== null && p1Roll !== p2Roll
						? p1Roll > p2Roll
							? 'p1'
							: 'p2'
						: null;
				const rollWinnerName =
					rollWinnerSlot === 'p1'
						? draft.p1.name
						: rollWinnerSlot === 'p2'
							? draft.p2.name
							: null;
				const rollWinnerChose = rollWinnerSlot
					? rollWinnerSlot === chosenSlot
						? 'team1'
						: 'team2'
					: null;
				draft.lastSideSelectEvent = {
					seq: (draft.lastSideSelectEvent?.seq ?? 0) + 1,
					winnerSlot: chosenSlot,
					p1Name: draft.p1.name,
					p1Avatar: draft.p1.avatarUrl,
					p2Name: draft.p2.name,
					p2Avatar: draft.p2.avatarUrl,
					roundName: draft.roundName,
					p1Roll,
					p2Roll,
					rollWinnerSlot,
					rollWinnerName,
					rollWinnerChose
				};
			}
		}
	}

	// Map Pool & Picks / Bans / Protects
	// BeatKhana 2026: match.mapPool.maps entries wrap the map in entry.map (sorted by entry.sequence)
	const rawPoolMaps: any[] = Array.isArray(match.mapPool?.maps) ? match.mapPool.maps : [];
	const rawPicksBans: any[] = Array.isArray(match.picksBans) ? match.picksBans : [];
	const sortedPicksBans = [...rawPicksBans].sort(
		(a, b) => Number(a?.flowOrder ?? 0) - Number(b?.flowOrder ?? 0)
	);
	let lastClearIdx = -1;
	for (let i = 0; i < sortedPicksBans.length; i++) {
		const pb = sortedPicksBans[i];
		if (!pb?.isPending && String(pb?.actionType ?? '').toLowerCase() === 'clearmaps') {
			lastClearIdx = i;
		}
	}
	const bkPicksBans =
		lastClearIdx >= 0 ? sortedPicksBans.slice(lastClearIdx + 1) : sortedPicksBans;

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
		const tGuid = String(pb.teamGuid ?? pb.team?.guid ?? '');
		if (tGuid) {
			if (team1Guid && tGuid === team1Guid) return 'p1';
			if (team2Guid && tGuid === team2Guid) return 'p2';
		}
		const aGuid = String(pb.actionerGuid ?? pb.actioner?.guid ?? '');
		if (aGuid) {
			if (team1Guid && aGuid === team1Guid) return 'p1';
			if (team2Guid && aGuid === team2Guid) return 'p2';
			if (side1?.userGuids.includes(aGuid)) return 'p1';
			if (side2?.userGuids.includes(aGuid)) return 'p2';
		}
		if (pb.side === 1 || pb.side === '1') return 'p1';
		if (pb.side === 2 || pb.side === '2') return 'p2';
		return null;
	};

	const bkMapActions = bkPicksBans
		.filter((pb) => !pb?.isPending && (isPickAction(pb) || isBanAction(pb) || isTbAction(pb)))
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
					!pb?.isPending &&
					(String(pb?.mapGuid ?? pb?.map?.guid ?? '') === mapGuid ||
						(hash && String(pb?.map?.hash ?? '').toUpperCase() === hash))
			);

			const protectAction = actionsForMap.find(isProtectAction);
			const mainAction = actionsForMap.find(
				(pb) => isPickAction(pb) || isBanAction(pb) || isTbAction(pb)
			);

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
				coverUrl: String(m?.imageUrl ?? existing?.coverUrl ?? DEFAULT_FALLBACK_AVATAR),
				characteristic: String(m?.characteristic ?? existing?.characteristic ?? 'Standard'),
				difficulty: normalizeDiff(m?.difficulty),
				modifiers:
					bkMods.length > 0
						? bkMods
						: isSameMatch && existing?.modifiers
							? [...existing.modifiers]
							: [],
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
				winner: null,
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

		// Emit lastDraftEvent when a same-match BeatKhana update records a new pick, ban, or tiebreaker
		if (isSameMatch) {
			let newestTransition: {
				mapId: string;
				kind: 'pick' | 'ban' | 'tb';
				by: PlayerSlot | null;
				order: number;
			} | null = null;

			for (const nextMap of mapped) {
				const prev =
					prevById.get(nextMap.id) ??
					(nextMap.hash ? prevByHash.get(nextMap.hash.toUpperCase()) : undefined);
				if (!prev || prev.status === nextMap.status) continue;
				if (
					nextMap.status !== 'picked' &&
					nextMap.status !== 'banned' &&
					nextMap.status !== 'tiebreaker'
				) {
					continue;
				}
				const kind =
					nextMap.status === 'tiebreaker'
						? 'tb'
						: nextMap.status === 'picked'
							? 'pick'
							: 'ban';
				const matchingAction = bkMapActions.find(
					(pb) =>
						String(pb?.mapGuid ?? pb?.map?.guid ?? '') === nextMap.id ||
						(nextMap.hash &&
							String(pb?.map?.hash ?? '').toUpperCase() === nextMap.hash.toUpperCase())
				);
				const order = Number(matchingAction?.flowOrder ?? 0);
				if (!newestTransition || order >= newestTransition.order) {
					newestTransition = {
						mapId: nextMap.id,
						kind,
						by: nextMap.actionedBy,
						order
					};
				}
			}

			if (newestTransition) {
				draft.lastDraftEvent = {
					seq: (draft.lastDraftEvent?.seq ?? 0) + 1,
					mapId: newestTransition.mapId,
					kind: newestTransition.kind,
					by: newestTransition.by
				};
				if (newestTransition.kind === 'pick' || newestTransition.kind === 'tb') {
					draft.activeMapId = newestTransition.mapId;
					draft.preview.mapId = newestTransition.mapId;
				}
				if (newestTransition.kind === 'pick') {
					draft.draftFlow.awaitingMapPlay = true;
				} else {
					draft.draftFlow.awaitingMapPlay = false;
				}
			}
		}

		// Keep active/preview map pointed at a real map in the new pool
		if (!isSameMatch || !mapped.some((m) => m.id === draft.activeMapId)) {
			const tbMap = mapped.find((m) => m.status === 'tiebreaker');
			const latestPicked = picked[picked.length - 1];
			const targetMap = latestPicked ?? tbMap ?? mapped[0];
			if (targetMap) {
				draft.activeMapId = targetMap.id;
				draft.preview.mapId = targetMap.id;
			}
		}
	} else if (!isSameMatch) {
		// Clear stale picks/bans/winners when switching to a match without an assigned pool yet
		for (const m of draft.maps) {
			m.status = 'available';
			m.actionedBy = null;
			m.pickOrder = null;
			m.protectedBy = null;
			m.winner = null;
		}
	}

	// Replay & Per-Map Scores (pass pre-resolved sides & swapSides so Side 1/2 swaps are respected everywhere)
	const replay = detectBeatKhanaReplay(match, side1Override, swapSides, resolved);
	draft.gameplay.isReplay = replay.isReplay;
	draft.gameplay.replaySide = replay.replaySide;
	draft.gameplay.toBeatAccuracy = replay.toBeatAccuracy;
	draft.gameplay.toBeatScore = replay.toBeatScore;

	// Trigger ReplayCallEvent once per newly detected BeatKhana replay call
	const noticeReplaySlot: PlayerSlot | null = (() => {
		if (bkNotice?.kind !== 'replay' || !bkNotice?.teamGuid) return null;
		const tGuid = String(bkNotice.teamGuid);
		if (team1Guid && tGuid === team1Guid) return 'p1';
		if (team2Guid && tGuid === team2Guid) return 'p2';
		return null;
	})();
	const replayCallerSlot: PlayerSlot | null =
		replay.isReplay && replay.replaySide
			? replay.replaySide === 'left'
				? 'p1'
				: 'p2'
			: noticeReplaySlot;
	const replaySig = replayCallerSlot
		? `${replay.isReplay ? 'score' : 'notice'}:${replayCallerSlot}:${replay.toBeatScore}:${Math.round(replay.toBeatAccuracy * 100)}:${draft.p1.replaysRemaining}:${draft.p2.replaysRemaining}`
		: null;

	if (!isSameMatch) {
		draft.draftFlow.bkReplaySignature = replaySig;
	} else if (replayCallerSlot && replaySig && replaySig !== draft.draftFlow.bkReplaySignature) {
		draft.draftFlow.bkReplaySignature = replaySig;
		const caller = replayCallerSlot === 'p1' ? draft.p1 : draft.p2;
		const opponent = replayCallerSlot === 'p1' ? draft.p2 : draft.p1;
		const replayMap =
			(bkNotice?.mapGuid
				? draft.maps.find((m) => m.id === String(bkNotice.mapGuid))
				: null) ??
			draft.maps.find((m) => m.id === draft.activeMapId) ??
			null;
		draft.lastReplayCallEvent = {
			seq: (draft.lastReplayCallEvent?.seq ?? 0) + 1,
			callerSlot: replayCallerSlot,
			callerName: caller.name,
			callerAvatar: caller.avatarUrl,
			opponentName: opponent.name,
			opponentAvatar: opponent.avatarUrl,
			replaysRemaining: caller.replaysRemaining,
			replaysMax: caller.replaysMax,
			mapName: replayMap?.songName,
			mapCoverUrl: replayMap?.coverUrl,
			toBeatAccuracy: replay.toBeatAccuracy > 0 ? replay.toBeatAccuracy : undefined,
			toBeatScore: replay.toBeatScore > 0 ? replay.toBeatScore : undefined,
			roundName: draft.roundName
		};
	} else if (!replay.isReplay && bkNotice?.kind !== 'replay') {
		draft.draftFlow.bkReplaySignature = null;
	}

	// BeatKhana! Team Break / Timeout sync (technical breaks remain local-only without a timer)
	const bkTimeout = operations?.timeout ?? match?.timeout ?? null;
	const serverTimeRaw =
		operations?.serverTime ?? bkPayload?.detail?.serverTime ?? bkPayload?.serverTime ?? null;
	const nowMs = Date.now();
	const parsedServerMs = serverTimeRaw ? Date.parse(String(serverTimeRaw)) : Number.NaN;
	const clockOffsetMs = Number.isFinite(parsedServerMs) ? nowMs - parsedServerMs : 0;
	const parsedEndsAtMs = bkTimeout?.endsAt
		? Date.parse(String(bkTimeout.endsAt)) + clockOffsetMs
		: Number.NaN;
	const isLocalTechnicalBreak =
		draft.breakTimeout.active &&
		draft.breakTimeout.source === 'manual' &&
		draft.breakTimeout.kind === 'technical';

	if (
		bkTimeout &&
		bkTimeout.kind !== 'technical' &&
		Number.isFinite(parsedEndsAtMs) &&
		parsedEndsAtMs > nowMs &&
		!isLocalTechnicalBreak
	) {
		let callerSlot: PlayerSlot | null = null;
		if (bkTimeout.teamGuid) {
			const tGuid = String(bkTimeout.teamGuid);
			if (team1Guid && tGuid === team1Guid) callerSlot = 'p1';
			else if (team2Guid && tGuid === team2Guid) callerSlot = 'p2';
		}
		const callerPlayer =
			callerSlot === 'p1' ? draft.p1 : callerSlot === 'p2' ? draft.p2 : null;
		const durationSeconds =
			typeof bkTimeout.durationSeconds === 'number' && bkTimeout.durationSeconds > 0
				? Math.round(bkTimeout.durationSeconds)
				: 300;
		const parsedStartedMs = bkTimeout.startedAt
			? Date.parse(String(bkTimeout.startedAt)) + clockOffsetMs
			: Number.NaN;
		const guid = String(bkTimeout.guid ?? `bk-${Math.round(parsedEndsAtMs)}`);

		draft.breakTimeout = {
			active: true,
			guid,
			kind: 'team',
			callerSlot,
			callerName: callerPlayer?.name ?? 'Team Break',
			callerAvatar: callerPlayer?.avatarUrl ?? DEFAULT_FALLBACK_AVATAR,
			durationSeconds,
			startedAtMs: Number.isFinite(parsedStartedMs)
				? parsedStartedMs
				: parsedEndsAtMs - durationSeconds * 1000,
			endsAtMs: parsedEndsAtMs,
			source: 'beatkhana',
			calledByName: bkTimeout.calledByName ? String(bkTimeout.calledByName) : null
		};
		draft.draftFlow.bkTimeoutGuid = guid;
	} else if (
		(operations && 'timeout' in operations && !bkTimeout) ||
		bkNotice?.kind === 'timeoutEnded'
	) {
		if (draft.breakTimeout.source === 'beatkhana') {
			draft.breakTimeout.active = false;
			draft.breakTimeout.guid = null;
			draft.breakTimeout.endsAtMs = null;
			draft.draftFlow.bkTimeoutGuid = null;
		}
	}

	const playedResults = buildPlayedResultsFromBeatKhana(
		match,
		draft.maps,
		side1Override,
		swapSides,
		resolved
	);
	draft.mapEnd.history = playedResults;
	for (const pm of draft.maps) {
		pm.winner = null;
	}
	if (playedResults.length > 0) {
		draft.mapEnd.currentResult = playedResults[playedResults.length - 1];
		for (const res of playedResults) {
			const pm = draft.maps.find((m) => m.id === res.mapId);
			if (pm && (res.winner === 'p1' || res.winner === 'p2')) {
				pm.winner = res.winner;
			}
		}
		if (draft.draftFlow.awaitingMapPlay) {
			const hasUnplayedPick = draft.maps.some(
				(m) => m.status === 'picked' && !playedResults.some((r) => r.mapId === m.id)
			);
			if (!hasUnplayedPick) {
				draft.draftFlow.awaitingMapPlay = false;
			}
		}
	} else if (!isSameMatch || !draft.maps.some((m) => m.id === draft.mapEnd.currentResult.mapId)) {
		const fallbackMap =
			draft.maps.find((m) => m.id === draft.activeMapId) ?? draft.maps[0];
		draft.mapEnd.currentResult = createBlankResultForMap(fallbackMap);
	}

	// Import Match Flow from BeatKhana when assigned to the match, keeping leading manual protects
	const rawFlowParts = Array.isArray(bkFlowRecord?.picksBansFlow)
		? bkFlowRecord.picksBansFlow
		: null;
	if (rawFlowParts && rawFlowParts.length > 0) {
		const resolvedDynamicActors = bkMapActions.map((pb) => resolveActor(pb));
		const playedMapWinners = playedResults.map((r) => r.winner);
		const bkSteps = parseBeatKhanaFlowSteps(
			rawFlowParts,
			resolvedDynamicActors,
			playedMapWinners
		);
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
					? `BeatKhana! / ${String(bkFlowRecord.flowName)}`
					: 'BeatKhana! Match Flow';
				draft.draftFlow.flipped = false;
				draft.draftFlow.bkFlowSignature = sig;
			} else if (draft.draftFlow.presetId === 'beatkhana') {
				let nonProtectIdx = 0;
				for (const st of draft.draftFlow.steps) {
					if (st.action === 'protect') continue;
					const updatedStep = bkSteps[nonProtectIdx];
					if (updatedStep && st.action !== 'tiebreaker') {
						st.actor = updatedStep.actor;
					}
					nonProtectIdx += 1;
				}
			}
		}
	}

	draft.draftFlow.bkMapActionCount = bkMapActions.length;
	draft.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(draft.draftFlow, draft.maps);

	// Clear stale live telemetry whenever the active map changes
	if (draft.activeMapId !== prevActiveMapId) {
		draft.gameplay.p1Telemetry = emptyTelemetry();
		draft.gameplay.p2Telemetry = emptyTelemetry();
	}

	return { p1EnrichQuery, p2EnrichQuery };
}
