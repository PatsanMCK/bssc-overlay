import { computeSyncedFlowStepIndex, parseBeatKhanaFlowSteps } from '$lib/draftFlows';
import {
	collectNumericIds,
	finiteNonNeg,
	normalizeAccuracy,
	normDiscordName
} from '$lib/format';
import { sanitizeMediaUrl } from '$lib/mediaUrl';
import { BEAT_SABER_MODIFIERS, toggleModifierList } from '$lib/modifiers';
import { createRollMatcher } from '$lib/shared/runtimeHelpers.mjs';
import type {
	DiscordRollEntry,
	DiscordRollsLive,
	LivePlayerTelemetry,
	OverlayState,
	PlayedMapResult,
	PlayerInfo,
	PlayerSlot,
	PoolMap
} from '$lib/types';

export interface PreResolvedBeatKhanaSides {
	bkPicksBans?: any[];
	side1Override?: string | null;
	resolved?: ReturnType<typeof resolveMatchSides>;
}

export interface ReplayDetection {
	isReplay: boolean;
	replaySide: 'left' | 'right' | null;
	toBeatAccuracy: number;
	toBeatScore: number;
	mapKey?: string | null;
	roundIndex?: number;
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
		if (!Number.isInteger(raw) || raw < 0) return 'ExpertPlus';
		const byNum: PoolMap['difficulty'][] = ['Easy', 'Normal', 'Hard', 'Expert', 'ExpertPlus'];
		if (raw < byNum.length) return byNum[raw];
		if (raw === 7) return 'Expert';
		return 'ExpertPlus';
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

const ISO_EPOCH_CACHE = new Map<string, number | null>();

export function parseMatchStartTimeMs(raw: unknown): number | null {
	if (raw === null || raw === undefined || raw === '') return null;
	if (typeof raw === 'number') {
		if (!Number.isFinite(raw) || raw < 1e8) return null;
		return raw < 1e11 ? raw * 1000 : raw;
	}
	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (!trimmed) return null;
		const cached = ISO_EPOCH_CACHE.get(trimmed);
		if (cached !== undefined) return cached;
		let result: number | null;
		if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
			const num = Number(trimmed);
			result = !Number.isFinite(num) || num < 1e8 ? null : num < 1e11 ? num * 1000 : num;
		} else {
			const parsed = Date.parse(trimmed);
			result = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
		}
		if (ISO_EPOCH_CACHE.size >= 512) ISO_EPOCH_CACHE.clear();
		ISO_EPOCH_CACHE.set(trimmed, result);
		return result;
	}
	return null;
}

const VALID_MODIFIERS = new Set<string>(BEAT_SABER_MODIFIERS.map((m) => m.code));

function nonEmptyStr(raw: unknown): string {
	return typeof raw === 'string' ? raw.trim() : '';
}

function finiteOrder(val: unknown, fallback = 0): number {
	if (val === null || val === undefined || val === '' || typeof val === 'boolean') return fallback;
	const n = typeof val === 'number' ? val : Number(val);
	return Number.isFinite(n) ? n : fallback;
}

function extractUserObjsFromTeam(team: any): any[] {
	const users: any[] = [];
	const seen = new Set<string>();
	const pushUser = (u: any) => {
		if (!u || typeof u !== 'object') return;
		const guid = u.guid ? String(u.guid) : '';
		if (guid) {
			if (seen.has(guid)) return;
			seen.add(guid);
		}
		users.push(u);
	};
	if (team?.captain) pushUser(team.captain);
	if (Array.isArray(team?.members)) {
		for (const m of team.members) {
			pushUser(m?.teamMember ?? m?.user ?? m);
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
	ssIds: string[];
	blIds: string[];
	allIds: string[];
	source: 'scoresaber' | 'beatleader';
} {
	if (!user) return { id: null, ssIds: [], blIds: [], allIds: [], source: 'scoresaber' };

	const allIds = collectNumericIds(
		user.scoresaberId,
		user.ssSteamId,
		user.ssOculusPCId,
		user.ssQuestId,
		user.beatleaderId,
		user.blSteamId,
		user.blOculusPCId,
		user.blQuestId,
		user.platformIds
	);

	// ScoreSaber priority (matching user preference)
	const ssIds = collectNumericIds(
		user.scoresaberId,
		user.ssSteamId,
		user.ssOculusPCId,
		user.ssQuestId
	);
	const blIds = collectNumericIds(
		user.beatleaderId,
		user.blSteamId,
		user.blOculusPCId,
		user.blQuestId
	);
	if (ssIds.length > 0) {
		return { id: ssIds[0], ssIds, blIds, allIds, source: 'scoresaber' };
	}

	// BeatLeader fallback
	if (blIds.length > 0) {
		return { id: blIds[0], ssIds, blIds, allIds, source: 'beatleader' };
	}

	return { id: allIds[0] ?? null, ssIds, blIds, allIds, source: 'scoresaber' };
}

function extractPlatformIdentityFromTeam(
	team: any,
	userGuids: string[],
	ctx?: ResolveSidesContext,
	taPlayerByGuid?: Map<string, any>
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
	const seenIds = new Set<string>();
	const pushNumeric = (val: unknown) => {
		const trimmed = val != null ? String(val).trim() : '';
		if (/^\d+$/.test(trimmed) && !seenIds.has(trimmed)) {
			seenIds.add(trimmed);
			liveTaIds.push(trimmed);
		}
	};

	const orderedGuids = [
		...userGuids.filter((g) => activeSet.has(g)),
		...userGuids.filter((g) => !activeSet.has(g))
	];

	if (ctx?.playerPlatformIds && typeof ctx.playerPlatformIds === 'object') {
		for (const g of orderedGuids) {
			pushNumeric((ctx.playerPlatformIds as Record<string, unknown>)[g]);
		}
	}
	if (taPlayerByGuid && taPlayerByGuid.size > 0) {
		for (const g of orderedGuids) {
			const p = taPlayerByGuid.get(g);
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
			if (ident.ssIds.includes(primaryId)) primarySource = 'scoresaber';
			else if (ident.blIds.includes(primaryId)) primarySource = 'beatleader';
			else primarySource = ident.source;
		}
		for (const cid of ident.allIds) {
			if (!seenIds.has(cid)) {
				seenIds.add(cid);
				mergedIds.push(cid);
			}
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

function slicePostClearPicksBans(rawPicksBans: readonly any[]): { entries: any[]; cleared: boolean } {
	if (!Array.isArray(rawPicksBans) || rawPicksBans.length === 0) return { entries: [], cleared: false };
	const sorted = [...rawPicksBans].sort((a, b) => finiteOrder(a?.flowOrder) - finiteOrder(b?.flowOrder));
	let lastClearIdx = -1;
	for (let i = 0; i < sorted.length; i++) {
		const pb = sorted[i];
		if (!pb?.isPending && String(pb?.actionType ?? '').toLowerCase() === 'clearmaps') {
			lastClearIdx = i;
		}
	}
	return lastClearIdx >= 0
		? { entries: sorted.slice(lastClearIdx + 1), cleared: true }
		: { entries: sorted, cleared: false };
}

/**
 * Extracts the chosen Side 1 (Team 1) team GUID from BeatKhana! 2026 payloads.
 * Respects `clearMaps` and prefers the latest completed `decideTeams` entry over a stale `match.side1TeamGuid`.
 */
export function extractSide1TeamGuid(
	match: any,
	operations?: any,
	preSlicedPicksBans?: readonly any[],
	wasCleared?: boolean
): string | null {
	if (operations?.side1TeamGuid) return String(operations.side1TeamGuid);

	const sliced =
		preSlicedPicksBans !== undefined
			? { entries: preSlicedPicksBans, cleared: Boolean(wasCleared) }
			: slicePostClearPicksBans(Array.isArray(match?.picksBans) ? match.picksBans : []);
	const activePicksBans = sliced.entries;
	let latestDecide: any = null;
	for (let i = 0; i < activePicksBans.length; i++) {
		const pb = activePicksBans[i];
		if (!pb?.isPending && String(pb?.actionType ?? '').toLowerCase() === 'decideteams') {
			latestDecide = pb;
		}
	}
	const fromDecide =
		latestDecide?.side1TeamGuid ??
		latestDecide?.teamGuid ??
		latestDecide?.actionerGuid ??
		latestDecide?.team?.guid ??
		latestDecide?.actioner?.guid ??
		null;
	if (fromDecide) return String(fromDecide);
	if (sliced.cleared) return null;

	const direct = match?.side1TeamGuid ?? null;
	return direct ? String(direct) : null;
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
	const taPlayerByGuid = new Map<string, any>();
	if (Array.isArray(ctx?.taPlayers)) {
		for (const entry of ctx.taPlayers) {
			const g = String(entry?.userGuid ?? entry?.guid ?? '');
			if (g && !taPlayerByGuid.has(g)) taPlayerByGuid.set(g, entry);
		}
	}

	const buildSlot = (
		team: any,
		teamGuid: string | null,
		points: number | null,
		replaysRemaining: number | null = null,
		replaysUsed: number | null = null
	): ResolvedTeamSlot | null => {
		if (!team) return null;
		const userGuids = extractUserGuidsFromTeamObj(team);
		const ident = extractPlatformIdentityFromTeam(team, userGuids, ctx, taPlayerByGuid);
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
			(a, b) => finiteOrder(a?.teamIndex) - finiteOrder(b?.teamIndex)
		);

		let first = sorted[0];
		let second = sorted[1] ?? null;
		let swapped = false;

		if (side1Guid && sorted.length >= 2) {
			const s1 = String(side1Guid);
			const matchIdx = sorted.findIndex(
				(t) => String(t?.teamGuid ?? t?.team?.guid ?? t?.guid ?? '') === s1
			);
			if (matchIdx > 0) {
				first = sorted[matchIdx];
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

export function getTeamDisplayName(team: any, fallback: string): string {
	if (!team || typeof team !== 'object') return fallback;
	const inner = team.team ?? team;
	if (!inner || typeof inner !== 'object') return fallback;
	if (inner.isSolo) {
		return (
			nonEmptyStr(inner.captain?.preferredName) ||
			nonEmptyStr(inner.captain?.username) ||
			nonEmptyStr(inner.captain?.name) ||
			nonEmptyStr(inner.name) ||
			fallback
		);
	}
	return (
		nonEmptyStr(inner.name) ||
		nonEmptyStr(inner.captain?.preferredName) ||
		nonEmptyStr(inner.captain?.username) ||
		fallback
	);
}

export function getTeamAvatarUrl(team: any, fallback: string): string {
	if (!team || typeof team !== 'object') return fallback;
	const inner = team.team ?? team;
	if (!inner || typeof inner !== 'object') return fallback;
	const candidates = inner.isSolo
		? [inner.captain?.avatarUrl, inner.imageUrl]
		: [inner.imageUrl, inner.captain?.avatarUrl];
	for (const raw of candidates) {
		const clean = sanitizeMediaUrl(raw, '', { allowRasterDataUri: true });
		if (clean) return clean;
	}
	return fallback;
}

export function getTeamCountry(team: any, fallback: string): string {
	const c = (team?.team ?? team)?.captain;
	return (
		(c?.ssCountry || c?.blCountry || c?.country || fallback || 'XX').toString().toUpperCase()
	);
}

function safeEpoch(raw: unknown, fallback = 0): number {
	if (raw === null || raw === undefined || raw === '') return fallback;
	const parsed = parseMatchStartTimeMs(raw);
	if (parsed !== null) return parsed;
	if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
	return fallback;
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

interface PreparedScore {
	raw: any;
	_epoch: number;
	_sortEpoch: number;
	_idx: number;
	mapKey: string;
}

function prepareMatchScores(rawScores: readonly any[]): {
	grouped: Map<string, PreparedScore[]>;
	latestMapKey: string;
} {
	const grouped = new Map<string, PreparedScore[]>();
	let lastValidEpoch = 0;
	let latestSortEpoch = -1;
	let latestMapKey = '';

	for (let idx = 0; idx < rawScores.length; idx++) {
		const s = rawScores[idx];
		const parsed = safeEpoch(s?.createdAt ?? s?.submittedAt, 0);
		if (parsed > lastValidEpoch) lastValidEpoch = parsed;
		const _epoch = parsed > 0 ? parsed : 0;
		const _sortEpoch = parsed > 0 ? parsed : lastValidEpoch > 0 ? lastValidEpoch + idx + 1 : 0;
		const mapKey = String(s?.mapGuid || s?.mapHashIfNotMap || s?.mapHash || 'unknown');
		if (_sortEpoch >= latestSortEpoch) {
			latestSortEpoch = _sortEpoch;
			latestMapKey = mapKey;
		}
		let arr = grouped.get(mapKey);
		if (!arr) {
			arr = [];
			grouped.set(mapKey, arr);
		}
		arr.push({ raw: s, _epoch, _sortEpoch, _idx: idx, mapKey });
	}
	return { grouped, latestMapKey };
}

function aggregateRoundBySlot(
	roundEntries: readonly any[],
	side1: ResolvedTeamSlot | null,
	side2: ResolvedTeamSlot | null
) {
	const latestByPlayer = new Map<string, { slot: PlayerSlot; entry: any }>();
	let anonSeq = 0;
	for (let i = 0; i < roundEntries.length; i++) {
		const item = roundEntries[i];
		const s = item?.raw ?? item;
		const slot = resolveScoreSlot(s, side1, side2);
		if (!slot) continue;
		const uid = String(s?.user?.guid ?? s?.userGuid ?? `${slot}-${anonSeq++}`);
		latestByPlayer.set(`${slot}:${uid}`, { slot, entry: s });
	}

	const makeAcc = () => ({
		score: 0,
		accSum: 0,
		count: 0,
		misses: 0,
		badCuts: 0,
		wallHits: 0,
		bombHits: 0,
		explicitFcFalse: false,
		lastEntry: null as any
	});
	const p1 = makeAcc();
	const p2 = makeAcc();

	for (const { slot, entry } of latestByPlayer.values()) {
		const tgt = slot === 'p1' ? p1 : p2;
		tgt.score += Math.floor(finiteNonNeg(entry?.score));
		tgt.accSum += normalizeAccuracy(entry?.accuracy);
		tgt.misses += Math.floor(finiteNonNeg(entry?.misses ?? entry?.notesMissed));
		tgt.badCuts += Math.floor(finiteNonNeg(entry?.badCuts));
		tgt.wallHits += Math.floor(finiteNonNeg(entry?.wallHits));
		tgt.bombHits += Math.floor(finiteNonNeg(entry?.bombHits));
		if (entry?.fullCombo === false || entry?.isFullCombo === false) tgt.explicitFcFalse = true;
		tgt.count += 1;
		tgt.lastEntry = entry;
	}

	return {
		p1: { ...p1, acc: p1.count > 0 ? p1.accSum / p1.count : 0 },
		p2: { ...p2, acc: p2.count > 0 ? p2.accSum / p2.count : 0 }
	};
}

function extractTeamSizeLimits(match: any): Map<string, number> | undefined {
	if (!Array.isArray(match?.teams)) return undefined;
	const limits = new Map<string, number>();
	for (const t of match.teams) {
		const guid = t?.teamGuid ?? t?.team?.guid;
		if (!guid) continue;
		const teamObj = t?.team ?? t;
		const memberCount = Array.isArray(teamObj?.members) ? teamObj.members.length : 0;
		if (teamObj?.isSolo === false && memberCount > 1) {
			limits.set(String(guid), memberCount);
		}
	}
	return limits.size > 0 ? limits : undefined;
}

export function groupScoreRounds(
	entries: any[],
	windowMs = 60_000,
	teamSizeLimits?: Map<string, number>
): any[][] {
	if (entries.length === 0) return [];
	let lastValid = 0;
	const withEpoch = entries.map((entry, idx) => {
		const raw = entry?.raw ?? entry;
		const hasPrecomputed = typeof entry?._epoch === 'number' && Number.isFinite(entry._epoch);
		const parsed = hasPrecomputed
			? entry._epoch
			: safeEpoch(raw?.createdAt ?? raw?.submittedAt, 0);
		if (parsed > lastValid) lastValid = parsed;
		const ep = parsed > 0 ? parsed : 0;
		const sortEp =
			typeof entry?._sortEpoch === 'number' && Number.isFinite(entry._sortEpoch)
				? entry._sortEpoch
				: parsed > 0
					? parsed
					: lastValid > 0
						? lastValid + idx + 1
						: 0;
		const order = typeof entry?._idx === 'number' ? entry._idx : idx;
		return { entry: raw, ep, sortEp, order };
	});
	withEpoch.sort((a, b) => a.sortEp - b.sortEp || a.order - b.order);

	const rounds: any[][] = [];
	let currentRound: any[] = [];
	let roundStartEp = 0;
	const seenCounts = new Map<string, number>();

	for (const { entry, ep } of withEpoch) {
		const explicitUserGuid = entry?.user?.guid ?? entry?.userGuid;
		const teamGuid = entry?.teamGuid ?? entry?.team?.guid;
		const userKey = String(explicitUserGuid ?? teamGuid ?? '');
		const maxAllowed =
			!explicitUserGuid && teamGuid && teamSizeLimits
				? (teamSizeLimits.get(String(teamGuid)) ?? 1)
				: 1;
		const seenCount = userKey ? (seenCounts.get(userKey) ?? 0) : 0;
		const startsNew =
			currentRound.length === 0 ||
			(userKey !== '' && seenCount >= maxAllowed) ||
			(ep > 0 && roundStartEp > 0 && Math.abs(ep - roundStartEp) > windowMs);

		if (startsNew) {
			currentRound = [entry];
			rounds.push(currentRound);
			roundStartEp = ep;
			seenCounts.clear();
			if (userKey) seenCounts.set(userKey, 1);
		} else {
			currentRound.push(entry);
			if (userKey) seenCounts.set(userKey, seenCount + 1);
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
	preResolved?: ReturnType<typeof resolveMatchSides>,
	prePrepared?: { grouped: Map<string, PreparedScore[]>; latestMapKey: string },
	preGroupedRounds?: Map<string, any[][]>
): ReplayDetection {
	const none: ReplayDetection = {
		isReplay: false,
		replaySide: null,
		toBeatAccuracy: 0,
		toBeatScore: 0,
		mapKey: null,
		roundIndex: -1
	};

	const rawScores: any[] = match?.results?.scores ?? match?.scores ?? [];
	if (!Array.isArray(rawScores) || rawScores.length === 0) return none;

	const resolved = preResolved ?? resolveMatchSides(match, side1Override);
	const side1 = swapSides ? resolved.side2 : resolved.side1;
	const side2 = swapSides ? resolved.side1 : resolved.side2;

	const { grouped, latestMapKey } = prePrepared ?? prepareMatchScores(rawScores);
	if (!latestMapKey) return none;

	const mapEntries = grouped.get(latestMapKey);
	if (!mapEntries || mapEntries.length === 0) return none;
	let rounds = preGroupedRounds?.get(latestMapKey);
	if (!rounds) {
		rounds = groupScoreRounds(mapEntries, 60_000, extractTeamSizeLimits(match));
		preGroupedRounds?.set(latestMapKey, rounds);
	}
	const latestRoundIdx = rounds.length - 1;
	const latestRound = rounds[latestRoundIdx];
	if (!latestRound || latestRound.length === 0) return none;

	const replayCaller = latestRound.find((s) => Boolean(s?.isCallingReplay));
	if (!replayCaller) return none;

	const callerSlot = resolveScoreSlot(replayCaller, side1, side2);
	if (!callerSlot) return none;
	const replaySide: 'left' | 'right' = callerSlot === 'p1' ? 'left' : 'right';

	const { p1, p2 } = aggregateRoundBySlot(latestRound, side1, side2);
	const t1Higher = p1.score > p2.score || (p1.score === p2.score && p1.acc >= p2.acc);
	return {
		isReplay: true,
		replaySide,
		toBeatScore: t1Higher ? p1.score : p2.score,
		toBeatAccuracy: t1Higher ? p1.acc : p2.acc,
		mapKey: latestMapKey,
		roundIndex: latestRoundIdx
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
	preResolved?: ReturnType<typeof resolveMatchSides>,
	prePrepared?: { grouped: Map<string, PreparedScore[]>; latestMapKey: string },
	preGroupedRounds?: Map<string, any[][]>,
	prePoolById?: Map<string, PoolMap>
): PlayedMapResult[] {
	const rawScores: any[] = match?.results?.scores ?? match?.scores ?? [];
	if (!Array.isArray(rawScores) || rawScores.length === 0) return [];

	const resolved = preResolved ?? resolveMatchSides(match, side1Override);
	const side1 = swapSides ? resolved.side2 : resolved.side1;
	const side2 = swapSides ? resolved.side1 : resolved.side2;
	const { grouped } = prePrepared ?? prepareMatchScores(rawScores);
	const teamLimits = extractTeamSizeLimits(match);

	const poolById = prePoolById ?? new Map<string, PoolMap>();
	const poolByHash = new Map<string, PoolMap>();
	for (const m of poolMaps) {
		if (!prePoolById) poolById.set(m.id, m);
		if (m.hash) poolByHash.set(m.hash.toLowerCase(), m);
	}

	const resultsWithEpoch: { epoch: number; idx: number; result: PlayedMapResult }[] = [];

	for (const [mapKey, entries] of grouped.entries()) {
		let rounds = preGroupedRounds?.get(mapKey);
		if (!rounds) {
			rounds = groupScoreRounds(entries, 60_000, teamLimits);
			preGroupedRounds?.set(mapKey, rounds);
		}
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

		const { p1: p1Agg, p2: p2Agg } = aggregateRoundBySlot(countedRound, side1, side2);
		if (p1Agg.count === 0 && p2Agg.count === 0) continue;

		const matchedMap = poolById.get(mapKey) ?? poolByHash.get(mapKey.toLowerCase());

		let winner: PlayedMapResult['winner'] = 'draw';
		if (p1Agg.score > p2Agg.score) winner = 'p1';
		else if (p2Agg.score > p1Agg.score) winner = 'p2';
		else if (p1Agg.acc > p2Agg.acc) winner = 'p1';
		else if (p2Agg.acc > p1Agg.acc) winner = 'p2';

		const pickedBy =
			matchedMap?.status === 'tiebreaker'
				? 'tb'
				: matchedMap?.status === 'picked'
					? matchedMap.actionedBy
					: null;

		const refEntry = p1Agg.lastEntry ?? p2Agg.lastEntry;
		let roundEpoch = 0;
		for (let i = 0; i < entries.length; i++) {
			const ep = entries[i]?._epoch ?? 0;
			if (ep > roundEpoch) roundEpoch = ep;
		}
		if (roundEpoch === 0) roundEpoch = resultsWithEpoch.length;

		resultsWithEpoch.push({
			epoch: roundEpoch,
			idx: resultsWithEpoch.length,
			result: {
				mapId: matchedMap?.id ?? mapKey,
				mapName: matchedMap?.songName ?? (nonEmptyStr(refEntry?.map?.name) || 'Unknown Map'),
				songAuthorName: matchedMap?.songAuthorName ?? '',
				levelAuthorName: matchedMap?.levelAuthorName ?? '',
				difficulty: matchedMap?.difficulty ?? 'ExpertPlus',
				modifiers: matchedMap?.modifiers ? [...matchedMap.modifiers] : [],
				coverUrl: sanitizeMediaUrl(matchedMap?.coverUrl, DEFAULT_FALLBACK_AVATAR),
				key: matchedMap?.key ?? '—',
				pickedBy,
				p1: {
					accuracy: Math.round(p1Agg.acc * 100) / 100,
					score: p1Agg.score,
					misses: p1Agg.misses,
					badCuts: p1Agg.badCuts,
					fullCombo:
						p1Agg.misses === 0 &&
						p1Agg.badCuts === 0 &&
						p1Agg.wallHits === 0 &&
						p1Agg.bombHits === 0 &&
						!p1Agg.explicitFcFalse &&
						p1Agg.score > 0
				},
				p2: {
					accuracy: Math.round(p2Agg.acc * 100) / 100,
					score: p2Agg.score,
					misses: p2Agg.misses,
					badCuts: p2Agg.badCuts,
					fullCombo:
						p2Agg.misses === 0 &&
						p2Agg.badCuts === 0 &&
						p2Agg.wallHits === 0 &&
						p2Agg.bombHits === 0 &&
						!p2Agg.explicitFcFalse &&
						p2Agg.score > 0
				},
				winner
			}
		});
	}

	resultsWithEpoch.sort((a, b) => a.epoch - b.epoch || a.idx - b.idx);
	return resultsWithEpoch.map((r) => r.result);
}

function normalizeBkModifiers(raw: any): string[] {
	if (!Array.isArray(raw)) return [];
	let out: string[] = [];
	for (let i = 0; i < raw.length; i++) {
		const item = raw[i];
		const rawCode =
			typeof item === 'string'
				? item
				: typeof item?.code === 'string'
					? item.code
					: typeof item?.shortName === 'string'
						? item.shortName
						: '';
		const code = rawCode.trim().toUpperCase();
		if (code && VALID_MODIFIERS.has(code) && !out.includes(code)) {
			out = toggleModifierList(out, code);
		}
	}
	return out;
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

function rollEntryKey(e: DiscordRollEntry): string {
	return e.messageId || e.userId || `${e.username}:${e.value}:${e.timestampMs}`;
}

export function resolveSideSelectRolls(
	p1: PlayerInfo,
	p2: PlayerInfo,
	chosenSlot: PlayerSlot,
	rolls?: DiscordRollsLive | null
): {
	p1Roll: number | null;
	p2Roll: number | null;
	rollWinnerSlot: PlayerSlot | null;
	rollWinnerName: string | null;
	rollWinnerChose: 'team1' | 'team2' | null;
} {
	if (!rolls) {
		return {
			p1Roll: null,
			p2Roll: null,
			rollWinnerSlot: null,
			rollWinnerName: null,
			rollWinnerChose: null
		};
	}

	const entries: DiscordRollEntry[] = [];
	const seenKeys = new Set<string>();
	const pushUnique = (e: DiscordRollEntry | null | undefined) => {
		if (!e) return;
		const k = rollEntryKey(e);
		if (!seenKeys.has(k)) {
			seenKeys.add(k);
			entries.push(e);
		}
	};
	pushUnique(rolls.p1Roll);
	pushUnique(rolls.p2Roll);
	if (Array.isArray(rolls.unmatched)) {
		for (const u of rolls.unmatched) pushUnique(u);
	}

	// Build unified manual assignment map from assignedPlayerName/assignedSlot hints so
	// global priority (discordId > manual > exact name > substring > slot fallback) prevents P1-greedy stealing.
	const manualHints = new Map<string, { slot: PlayerSlot | null; playerName: string | null }>();
	for (const e of entries) {
		if (!e.userId) continue;
		if (e.assignedSlot === 'p1' || e.assignedSlot === 'p2' || e.assignedPlayerName) {
			manualHints.set(e.userId, {
				slot: e.assignedSlot === 'p1' || e.assignedSlot === 'p2' ? e.assignedSlot : null,
				playerName: e.assignedPlayerName ?? null
			});
		}
	}

	const matchEntry = createRollMatcher(p1, p2, manualHints.size > 0 ? manualHints : null);
	// Score entries by unified priority (note: discordId=3 beats manual=4 only if manual wasn't set by ID;
	// here assignedPlayerName can come from name matching, so evaluate discordId first at priority 5,
	// then explicit manual assignment at 4, then name matches at 2/1).
	const p1Ids = new Set(p1.discordIds ?? []);
	const p2Ids = new Set(p2.discordIds ?? []);
	const ranked = entries
		.map((e, idx) => {
			const inP1 = Boolean(e.userId) && p1Ids.has(e.userId);
			const inP2 = Boolean(e.userId) && p2Ids.has(e.userId);
			if (inP1 && !inP2) return { e, slot: 'p1' as PlayerSlot, priority: 5, idx };
			if (inP2 && !inP1) return { e, slot: 'p2' as PlayerSlot, priority: 5, idx };
			const m = matchEntry(e);
			if (m.slot === 'p1' || m.slot === 'p2') {
				return { e, slot: m.slot as PlayerSlot, priority: m.priority, idx };
			}
			if (e === rolls.p1Roll && !e.assignedPlayerName) return { e, slot: 'p1' as PlayerSlot, priority: 0.5, idx };
			if (e === rolls.p2Roll && !e.assignedPlayerName) return { e, slot: 'p2' as PlayerSlot, priority: 0.5, idx };
			return { e, slot: null, priority: 0, idx };
		})
		.filter((x): x is { e: DiscordRollEntry; slot: PlayerSlot; priority: number; idx: number } => x.slot !== null)
		.sort((a, b) => b.priority - a.priority || b.e.timestampMs - a.e.timestampMs || a.idx - b.idx);

	let p1Entry: DiscordRollEntry | null = null;
	let p2Entry: DiscordRollEntry | null = null;
	const usedKeys = new Set<string>();
	for (const item of ranked) {
		const k = rollEntryKey(item.e);
		if (usedKeys.has(k)) continue;
		if (item.slot === 'p1' && !p1Entry) {
			p1Entry = item.e;
			usedKeys.add(k);
		} else if (item.slot === 'p2' && !p2Entry) {
			p2Entry = item.e;
			usedKeys.add(k);
		}
	}

	const p1Roll = p1Entry?.value ?? null;
	const p2Roll = p2Entry?.value ?? null;

	const rollWinnerSlot: PlayerSlot | null =
		p1Roll !== null && p2Roll !== null && p1Roll !== p2Roll
			? p1Roll > p2Roll
				? 'p1'
				: 'p2'
			: null;
	const rollWinnerName =
		rollWinnerSlot === 'p1' ? p1.name : rollWinnerSlot === 'p2' ? p2.name : null;
	const rollWinnerChose = rollWinnerSlot
		? rollWinnerSlot === chosenSlot
			? 'team1'
			: 'team2'
		: null;
	return { p1Roll, p2Roll, rollWinnerSlot, rollWinnerName, rollWinnerChose };
}

/**
 * Merges a BeatKhana! OverlaySnapshot or MatchLiveDetail payload into OverlayState.
 * Returns platform IDs needing optional ScoreSaber/BeatLeader rank+PP enrichment.
 */
export function applyBeatKhanaOverlayToState(
	draft: OverlayState,
	bkPayload: any,
	discordRolls?: DiscordRollsLive | null,
	preResolved?: PreResolvedBeatKhanaSides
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
		typeof bkSettings?.replaysPerMatch === 'number' &&
		Number.isFinite(bkSettings.replaysPerMatch) &&
		bkSettings.replaysPerMatch > 0
			? Math.floor(bkSettings.replaysPerMatch)
			: typeof match?.replaysPerMatch === 'number' &&
				  Number.isFinite(match.replaysPerMatch) &&
				  match.replaysPerMatch > 0
				? Math.floor(match.replaysPerMatch)
				: null;

	const rawPicksBans: any[] = Array.isArray(match.picksBans) ? match.picksBans : [];
	const slicedPb = preResolved?.bkPicksBans
		? { entries: preResolved.bkPicksBans, cleared: false }
		: slicePostClearPicksBans(rawPicksBans);
	const bkPicksBans = slicedPb.entries;
	const side1Override =
		preResolved?.side1Override !== undefined
			? preResolved.side1Override
			: bkPayload?._preResolved?.side1Override !== undefined
				? bkPayload._preResolved.side1Override
				: extractSide1TeamGuid(match, operations, bkPicksBans, slicedPb.cleared);
	const incomingSide1Guid = side1Override ? String(side1Override) : null;
	let decideTeamsCount = 0;
	for (let i = 0; i < bkPicksBans.length; i++) {
		const pb = bkPicksBans[i];
		if (!pb?.isPending && String(pb?.actionType ?? '').toLowerCase() === 'decideteams') {
			decideTeamsCount += 1;
		}
	}
	const sidesCtx: ResolveSidesContext = {
		activePlayerGuids: Array.isArray(operations?.activePlayerGuids)
			? operations.activePlayerGuids
			: undefined,
		playerPlatformIds: operations?.playerPlatformIds ?? null,
		taPlayers: Array.isArray(taState?.players) ? taState.players : null
	};

	const resolved = preResolved?.resolved ?? bkPayload?._preResolved?.resolved ?? resolveMatchSides(match, side1Override, sidesCtx);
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
	const prevDecideCount = Math.min(draft.draftFlow.bkDecideTeamsCount ?? 0, decideTeamsCount);
	const sideChanged = isSameMatch && incomingSide1Guid !== prevSide1Guid;
	const decideAdded = isSameMatch && decideTeamsCount > prevDecideCount;

	// When BeatKhana records a fresh Team 1 selection, clear any prior manual swap so Team 1 is always on the left (P1)
	if ((sideChanged || decideAdded) && incomingSide1Guid) {
		const wasSwapped = Boolean(draft.beatkhana.swapSides);
		draft.beatkhana.swapSides = false;
		if (wasSwapped) {
			const flipSlot = (s: PlayerSlot | null): PlayerSlot | null =>
				s === 'p1' ? 'p2' : s === 'p2' ? 'p1' : null;
			for (const m of draft.maps) {
				m.protectedBy = flipSlot(m.protectedBy);
			}
			for (const st of draft.draftFlow.steps) {
				if (st.action === 'protect') st.actor = flipSlot(st.actor);
			}
			draft.draftFlow.history = draft.draftFlow.history.map((h) => ({
				...h,
				actor: flipSlot(h.actor),
				prevActionedBy: flipSlot(h.prevActionedBy),
				prevProtectedBy: flipSlot(h.prevProtectedBy)
			}));
			if (draft.lastDraftEvent) {
				draft.lastDraftEvent = { ...draft.lastDraftEvent, by: flipSlot(draft.lastDraftEvent.by) };
			}
		}
		if (draft.draftFlow.presetId === 'beatkhana') {
			draft.draftFlow.flipped = false;
		}
	}
	if (isSameMatch && decideTeamsCount < (draft.draftFlow.bkDecideTeamsCount ?? 0)) {
		draft.draftFlow.bkDecideTeamsCount = decideTeamsCount;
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
	if (typeof match.maxScore === 'number' && Number.isFinite(match.maxScore) && match.maxScore > 0) {
		draft.bestOf = Math.min(15, Math.max(1, Math.floor(match.maxScore) * 2 - 1));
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
		const prevPlatformSet = new Set(player.platformIds ?? []);
		const team = side.team;
		const nextName = getTeamDisplayName(team, isSameMatch ? prevName : fallbackName);
		const idChanged =
			side.platformId !== null &&
			side.platformId !== prevId &&
			!prevPlatformSet.has(side.platformId) &&
			!side.platformIds.includes(prevId);
		const changedPlayer =
			!isSameMatch ||
			nextName.toLowerCase() !== prevName.toLowerCase() ||
			idChanged;

		player.name = nextName;
		const teamAvatar = getTeamAvatarUrl(team, '');
		if (teamAvatar) player.avatarUrl = teamAvatar;
		else if (changedPlayer) player.avatarUrl = DEFAULT_FALLBACK_AVATAR;

		player.country = getTeamCountry(team, changedPlayer ? 'XX' : player.country);
		if (typeof team.seed === 'number' && Number.isFinite(team.seed) && team.seed >= 0) {
			player.seed = Math.floor(team.seed);
		} else if (!isSameMatch) {
			player.seed = defaultSeed;
		}

		if (side.points !== null && Number.isFinite(side.points)) {
			player.score = Math.min(99, Math.max(0, Math.floor(side.points)));
		} else if (!isSameMatch) {
			player.score = 0;
		}

		if (side.replaysRemaining !== null && Number.isFinite(side.replaysRemaining)) {
			const rem = Math.max(0, Math.floor(side.replaysRemaining));
			player.replaysRemaining = rem;
			if (side.replaysUsed !== null && Number.isFinite(side.replaysUsed)) {
				player.replaysMax = Math.max(1, rem + Math.max(0, Math.floor(side.replaysUsed)));
			} else if (configuredMaxReplays !== null) {
				player.replaysMax = Math.max(configuredMaxReplays, rem);
			} else {
				player.replaysMax = Math.max(player.replaysMax || 1, rem);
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
				const rollSummary = resolveSideSelectRolls(draft.p1, draft.p2, chosenSlot, discordRolls);
				draft.lastSideSelectEvent = {
					seq: (draft.lastSideSelectEvent?.seq ?? 0) + 1,
					winnerSlot: chosenSlot,
					p1Name: draft.p1.name,
					p1Avatar: draft.p1.avatarUrl,
					p2Name: draft.p2.name,
					p2Avatar: draft.p2.avatarUrl,
					roundName: draft.roundName,
					source: 'beatkhana',
					...rollSummary
				};
			}
		}
	}

	// Map Pool & Picks / Bans / Protects
	// BeatKhana 2026: match.mapPool.maps entries wrap the map in entry.map (sorted by entry.sequence)
	const rawPoolMaps: any[] = Array.isArray(match.mapPool?.maps) ? match.mapPool.maps : [];

	const isProtectAction = (pb: any) =>
		Boolean(pb?.isProtect) || String(pb?.actionType ?? '').toLowerCase().includes('protect');
	const isPickAction = (pb: any) =>
		Boolean(pb?.isPick) || String(pb?.actionType ?? '').toLowerCase() === 'mappick';
	const isBanAction = (pb: any) =>
		Boolean(pb?.isBan) || String(pb?.actionType ?? '').toLowerCase() === 'mapban';
	const isTbAction = (pb: any) =>
		Boolean(pb?.isTB) || String(pb?.actionType ?? '').toLowerCase().includes('tiebreaker');

	const side1UserSet = new Set(side1?.userGuids ?? []);
	const side2UserSet = new Set(side2?.userGuids ?? []);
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
			if (side1UserSet.has(aGuid)) return 'p1';
			if (side2UserSet.has(aGuid)) return 'p2';
		}
		if (pb.side === 1 || pb.side === '1') return swapSides ? 'p2' : 'p1';
		if (pb.side === 2 || pb.side === '2') return swapSides ? 'p1' : 'p2';
		return null;
	};

	// Index non-pending picksBans by mapGuid and uppercase hash in O(P), keeping LATEST action per map
	const latestProtectByGuid = new Map<string, any>();
	const latestProtectByHash = new Map<string, any>();
	const latestMainByGuid = new Map<string, any>();
	const latestMainByHash = new Map<string, any>();
	const bkMapActions: any[] = [];
	const uniqueActionedMaps = new Set<string>();

	for (const pb of bkPicksBans) {
		if (pb?.isPending) continue;
		const mGuid = String(pb?.mapGuid ?? pb?.map?.guid ?? '');
		const mHash = String(pb?.map?.hash ?? '').toUpperCase();
		if (isProtectAction(pb)) {
			if (mGuid) latestProtectByGuid.set(mGuid, pb);
			if (mHash) latestProtectByHash.set(mHash, pb);
		}
		if (isPickAction(pb) || isBanAction(pb) || isTbAction(pb)) {
			const dedupKey = (mGuid || mHash).toUpperCase();
			if (!dedupKey || !uniqueActionedMaps.has(dedupKey)) {
				bkMapActions.push(pb);
			} else {
				const prevIdx = bkMapActions.findIndex(
					(existing) =>
						String(existing?.mapGuid ?? existing?.map?.guid ?? existing?.map?.hash ?? '').toUpperCase() ===
						dedupKey
				);
				if (prevIdx >= 0) bkMapActions[prevIdx] = pb;
			}
			if (dedupKey) uniqueActionedMaps.add(dedupKey);
			if (mGuid) latestMainByGuid.set(mGuid, pb);
			if (mHash) latestMainByHash.set(mHash, pb);
		}
	}

	if (rawPoolMaps.length > 0) {
		if (match.mapPool?.name) {
			draft.poolName = String(match.mapPool.name);
		}

		const sortedEntries = [...rawPoolMaps].sort(
			(a, b) => finiteOrder(a?.sequence) - finiteOrder(b?.sequence)
		);
		const prevById = new Map(draft.maps.map((m) => [m.id, m]));
		const prevByHash = new Map(draft.maps.map((m) => [m.hash.toUpperCase(), m]));

		const mapped: PoolMap[] = sortedEntries.map((entry, idx) => {
			// Unwrap BeatKhana 2026 join wrapper `{ guid, mapGuid, sequence, map: { ... } }` OR legacy flat object
			const m = entry?.map ?? entry;
			const mapGuid = String(entry?.mapGuid ?? m?.guid ?? entry?.guid ?? m?.hash ?? idx);
			const hash = String(m?.hash ?? '').toUpperCase();
			const existing = prevById.get(mapGuid) ?? (hash ? prevByHash.get(hash) : undefined);

			const protectAction =
				latestProtectByGuid.get(mapGuid) ?? (hash ? latestProtectByHash.get(hash) : undefined);
			const mainAction =
				latestMainByGuid.get(mapGuid) ?? (hash ? latestMainByHash.get(hash) : undefined);

			let status: PoolMap['status'] = 'available';
			if (isTbAction(mainAction)) status = 'tiebreaker';
			else if (isPickAction(mainAction)) status = 'picked';
			else if (isBanAction(mainAction)) status = 'banned';

			const bsStats = m?.bsMapStats?.beatsaver;
			const bsMapStats = m?.bsMapStats?.bsmap;
			const nps = finiteNonNeg(
				m?.nps ?? bsStats?.nps ?? bsMapStats?.nps?.mapped ?? existing?.nps ?? 0
			);
			const duration = finiteNonNeg(m?.duration ?? bsStats?.duration ?? existing?.duration ?? 0);
			const bkMods = normalizeBkModifiers(m?.modifiers);

			const rawStars = optionalFinite(m?.stars ?? bsStats?.stars ?? existing?.stars);
			return {
				id: mapGuid,
				hash,
				key: nonEmptyStr(m?.key) || existing?.key || '—',
				songName: nonEmptyStr(m?.name) || existing?.songName || 'Unknown Map',
				songSubName: nonEmptyStr(m?.subName) || existing?.songSubName || '',
				songAuthorName: nonEmptyStr(m?.artist) || existing?.songAuthorName || '',
				levelAuthorName: nonEmptyStr(m?.mapper) || existing?.levelAuthorName || '',
				coverUrl:
					sanitizeMediaUrl(m?.imageUrl, '') ||
					sanitizeMediaUrl(existing?.coverUrl, DEFAULT_FALLBACK_AVATAR),
				characteristic: nonEmptyStr(m?.characteristic) || existing?.characteristic || 'Standard',
				difficulty: normalizeDiff(m?.difficulty),
				modifiers:
					bkMods.length > 0
						? bkMods
						: isSameMatch && existing?.modifiers
							? [...existing.modifiers]
							: [],
				bpm: finiteNonNeg(m?.bpm ?? existing?.bpm ?? 0),
				duration,
				njs: finiteNonNeg(m?.njs ?? bsStats?.njs ?? existing?.njs ?? 0),
				nps: Math.round(nps * 100) / 100,
				notes: Math.floor(finiteNonNeg(m?.notes ?? bsStats?.notes ?? existing?.notes ?? 0)),
				stars: rawStars !== undefined && rawStars >= 0 ? Math.min(100, rawStars) : null,
				status,
				actionedBy: resolveActor(mainAction),
				pickOrder: isPickAction(mainAction) ? finiteOrder(mainAction?.flowOrder, 99) : null,
				// Preserve manual operator protects across same-match updates when BeatKhana doesn't have protects
				protectedBy:
					status === 'banned'
						? null
						: (resolveActor(protectAction) ?? (isSameMatch ? (existing?.protectedBy ?? null) : null)),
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
				const matchingAction =
					latestMainByGuid.get(nextMap.id) ??
					(nextMap.hash ? latestMainByHash.get(nextMap.hash.toUpperCase()) : undefined);
				const order = finiteOrder(matchingAction?.flowOrder);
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
				draft.draftFlow.awaitingMapPlay = newestTransition.kind === 'pick';
			} else if (slicedPb.cleared && uniqueActionedMaps.size === 0) {
				draft.draftFlow.awaitingMapPlay = false;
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

	const mapById = new Map(draft.maps.map((m) => [m.id, m]));

	const rawScores: any[] = match?.results?.scores ?? match?.scores ?? [];
	const preparedScores = Array.isArray(rawScores) && rawScores.length > 0 ? prepareMatchScores(rawScores) : undefined;
	const groupedRoundsCache = preparedScores ? new Map<string, any[][]>() : undefined;

	// Replay & Per-Map Scores (pass pre-resolved sides, swapSides & preparedScores so we only parse/group once)
	const replay = detectBeatKhanaReplay(
		match,
		side1Override,
		swapSides,
		resolved,
		preparedScores,
		groupedRoundsCache
	);
	draft.gameplay.isReplay = replay.isReplay;
	draft.gameplay.replaySide = replay.replaySide;
	draft.gameplay.toBeatAccuracy = replay.toBeatAccuracy;
	draft.gameplay.toBeatScore = replay.toBeatScore;

	// Trigger ReplayCallEvent once per newly detected BeatKhana replay call (exact-once across notice->score split AND multi-round replays)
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
	const replayMapId = String(replay.mapKey || bkNotice?.mapGuid || draft.activeMapId || 'active');
	const baseReplaySig = replayCallerSlot ? `${replayCallerSlot}:${replayMapId}` : null;
	const fullReplaySig =
		baseReplaySig && replay.isReplay && typeof replay.roundIndex === 'number' && replay.roundIndex >= 0
			? `${baseReplaySig}:r${replay.roundIndex}`
			: baseReplaySig;

	if (!isSameMatch) {
		draft.draftFlow.bkReplaySignature = fullReplaySig;
	} else if (replayCallerSlot && fullReplaySig && baseReplaySig) {
		const prevSig = draft.draftFlow.bkReplaySignature ?? null;
		const isNoticeUpgrade = prevSig === baseReplaySig && fullReplaySig !== baseReplaySig;
		if (fullReplaySig !== prevSig && !isNoticeUpgrade) {
			draft.draftFlow.bkReplaySignature = fullReplaySig;
			const caller = replayCallerSlot === 'p1' ? draft.p1 : draft.p2;
			const replayMap =
				(replay.mapKey ? mapById.get(replay.mapKey) : undefined) ??
				(bkNotice?.mapGuid ? mapById.get(String(bkNotice.mapGuid)) : undefined) ??
				(draft.activeMapId ? mapById.get(draft.activeMapId) : undefined) ??
				null;
			draft.lastReplayCallEvent = {
				seq: (draft.lastReplayCallEvent?.seq ?? 0) + 1,
				callerSlot: replayCallerSlot,
				callerName: caller.name,
				callerAvatar: caller.avatarUrl,
				replaysRemaining: caller.replaysRemaining,
				replaysMax: caller.replaysMax,
				mapName: replayMap?.songName,
				mapCoverUrl: replayMap?.coverUrl,
				toBeatAccuracy: replay.toBeatAccuracy > 0 ? replay.toBeatAccuracy : undefined,
				toBeatScore: replay.toBeatScore > 0 ? replay.toBeatScore : undefined,
				roundName: draft.roundName
			};
		} else {
			if (isNoticeUpgrade) draft.draftFlow.bkReplaySignature = fullReplaySig;
			if (draft.lastReplayCallEvent) {
				if (replay.toBeatAccuracy > 0 && !draft.lastReplayCallEvent.toBeatAccuracy) {
					draft.lastReplayCallEvent.toBeatAccuracy = replay.toBeatAccuracy;
				}
				if (replay.toBeatScore > 0 && !draft.lastReplayCallEvent.toBeatScore) {
					draft.lastReplayCallEvent.toBeatScore = replay.toBeatScore;
				}
			}
		}
	} else if (!replay.isReplay && bkNotice?.kind !== 'replay') {
		const prevSig = draft.draftFlow.bkReplaySignature ?? null;
		// Preserve a notice-only replay signature until scores for that target map arrive (avoid double-firing on intermediate updates)
		const isPendingNoticeSig = Boolean(prevSig && !/:r\d+$/.test(prevSig));
		const pendingMapKey = isPendingNoticeSig && prevSig ? prevSig.slice(3) : '';
		const pendingMapHasScores = Boolean(
			pendingMapKey && (preparedScores?.grouped.get(pendingMapKey)?.length ?? 0) > 0
		);
		if (!isPendingNoticeSig || pendingMapHasScores) {
			draft.draftFlow.bkReplaySignature = null;
		}
	}

	// BeatKhana! Team Break / Timeout sync (technical breaks remain local-only without a timer)
	const bkTimeout = operations?.timeout ?? match?.timeout ?? null;
	const bkTimeoutKind = String(bkTimeout?.kind ?? '').trim().toLowerCase();
	const serverTimeRaw =
		operations?.serverTime ?? bkPayload?.detail?.serverTime ?? bkPayload?.serverTime ?? null;
	const nowMs = Date.now();
	const parsedServerMs = parseMatchStartTimeMs(serverTimeRaw);
	const clockOffsetMs = parsedServerMs !== null ? nowMs - parsedServerMs : 0;
	const rawEndsAtMs = parseMatchStartTimeMs(bkTimeout?.endsAt);
	const parsedEndsAtMs = rawEndsAtMs !== null ? rawEndsAtMs + clockOffsetMs : Number.NaN;
	const isLocalTechnicalBreak =
		draft.breakTimeout.active &&
		draft.breakTimeout.source === 'manual' &&
		draft.breakTimeout.kind === 'technical';

	if (
		bkTimeout &&
		bkTimeoutKind !== 'technical' &&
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
			typeof bkTimeout.durationSeconds === 'number' &&
			Number.isFinite(bkTimeout.durationSeconds) &&
			bkTimeout.durationSeconds > 0
				? Math.min(86400, Math.round(bkTimeout.durationSeconds))
				: 300;
		const rawStartedMs = parseMatchStartTimeMs(bkTimeout.startedAt);
		const parsedStartedMs = rawStartedMs !== null ? rawStartedMs + clockOffsetMs : Number.NaN;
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
			source: 'beatkhana'
		};
	} else if (
		(operations && 'timeout' in operations && !bkTimeout) ||
		bkNotice?.kind === 'timeoutEnded' ||
		(bkTimeout && bkTimeoutKind !== 'technical' && Number.isFinite(parsedEndsAtMs) && parsedEndsAtMs <= nowMs)
	) {
		if (draft.breakTimeout.source === 'beatkhana') {
			draft.breakTimeout.active = false;
			draft.breakTimeout.guid = null;
			draft.breakTimeout.endsAtMs = null;
		}
	}

	const playedResults = buildPlayedResultsFromBeatKhana(
		match,
		draft.maps,
		side1Override,
		swapSides,
		resolved,
		preparedScores,
		groupedRoundsCache,
		mapById
	);
	draft.mapEnd.history = playedResults;
	for (const pm of draft.maps) {
		pm.winner = null;
	}
	if (playedResults.length > 0) {
		draft.mapEnd.currentResult = playedResults[playedResults.length - 1];
		const playedIds = new Set<string>();
		for (const res of playedResults) {
			playedIds.add(res.mapId);
			const pm = mapById.get(res.mapId);
			if (pm && (res.winner === 'p1' || res.winner === 'p2')) {
				pm.winner = res.winner;
			}
		}
		if (draft.draftFlow.awaitingMapPlay) {
			const hasUnplayedPick = draft.maps.some(
				(m) => m.status === 'picked' && !playedIds.has(m.id)
			);
			if (!hasUnplayedPick) {
				draft.draftFlow.awaitingMapPlay = false;
			}
		}
	} else if (!isSameMatch || !mapById.has(draft.mapEnd.currentResult.mapId)) {
		const fallbackMap =
			(draft.activeMapId ? mapById.get(draft.activeMapId) : undefined) ?? draft.maps[0];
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
			playedMapWinners,
			swapSides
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
				draft.draftFlow.flipped = false;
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

	draft.draftFlow.bkMapActionCount = uniqueActionedMaps.size;
	draft.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(draft.draftFlow, draft.maps);

	// Clear stale live telemetry whenever the active map changes
	if (draft.activeMapId !== prevActiveMapId) {
		draft.gameplay.p1Telemetry = emptyTelemetry();
		draft.gameplay.p2Telemetry = emptyTelemetry();
	}

	return { p1EnrichQuery, p2EnrichQuery };
}

function optionalFinite(raw: unknown): number | undefined {
	if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return undefined;
	const n = typeof raw === 'number' ? raw : Number(raw);
	return Number.isFinite(n) ? n : undefined;
}

export function parseRealtimeScore(raw: any): LivePlayerTelemetry {
	const scoreWithModifiers = optionalFinite(raw?.scoreWithModifiers ?? raw?.modifiedScore);
	const baseScore = optionalFinite(raw?.score);
	const chosenScore = Math.max(0, scoreWithModifiers ?? baseScore ?? 0);

	const maxScore = optionalFinite(raw?.maxScore);
	const maxScoreWithModifiers = optionalFinite(raw?.maxScoreWithModifiers);
	const chosenMax = Math.max(0, maxScoreWithModifiers ?? maxScore ?? 0);

	const explicitAcc = optionalFinite(raw?.accuracy);
	let accuracy = 0;
	if (explicitAcc !== undefined && (explicitAcc > 0 || chosenScore === 0)) {
		accuracy = normalizeAccuracy(explicitAcc);
	} else if (chosenMax > 0 && chosenScore > 0) {
		accuracy = Math.min(100, Math.max(0, (chosenScore / chosenMax) * 100));
	}

	const tel: LivePlayerTelemetry = {
		accuracy,
		score: Math.floor(chosenScore),
		combo: Math.floor(finiteNonNeg(raw?.combo)),
		notesMissed: Math.floor(finiteNonNeg(raw?.notesMissed ?? raw?.misses)),
		badCuts: Math.floor(finiteNonNeg(raw?.badCuts)),
		wallHits: Math.floor(finiteNonNeg(raw?.wallHits)),
		bombHits: Math.floor(finiteNonNeg(raw?.bombHits))
	};

	const songPosition = optionalFinite(raw?.songPosition);
	const maxCombo = optionalFinite(raw?.maxCombo);
	const playerHealth = optionalFinite(raw?.playerHealth ?? raw?.health);

	if (songPosition !== undefined && songPosition >= 0) tel.songPosition = songPosition;
	if (scoreWithModifiers !== undefined && scoreWithModifiers >= 0) {
		tel.scoreWithModifiers = Math.floor(scoreWithModifiers);
	}
	if (maxScore !== undefined && maxScore >= 0) tel.maxScore = Math.floor(maxScore);
	if (maxScoreWithModifiers !== undefined && maxScoreWithModifiers >= 0) {
		tel.maxScoreWithModifiers = Math.floor(maxScoreWithModifiers);
	}
	if (maxCombo !== undefined && maxCombo >= 0) tel.maxCombo = Math.floor(maxCombo);
	if (playerHealth !== undefined) tel.playerHealth = Math.max(0, Math.min(1, playerHealth));

	return tel;
}

/**
 * Equivariant P1 <-> P2 side swap across players, maps, draft flow (including BeatKhana flows),
 * match history, live telemetry, replay side, and active team break.
 */
export function swapOverlaySides(d: OverlayState): void {
	const swapSlot = (s: PlayerSlot | null): PlayerSlot | null =>
		s === 'p1' ? 'p2' : s === 'p2' ? 'p1' : null;
	const swapResult = (r: PlayedMapResult): PlayedMapResult => ({
		...r,
		pickedBy: r.pickedBy === 'p1' ? 'p2' : r.pickedBy === 'p2' ? 'p1' : r.pickedBy,
		p1: { ...r.p2 },
		p2: { ...r.p1 },
		winner: r.winner === 'p1' ? 'p2' : r.winner === 'p2' ? 'p1' : r.winner
	});

	const prevP1 = d.p1;
	const prevP2 = d.p2;
	d.p1 = { ...prevP2, id: 'p1' };
	d.p2 = { ...prevP1, id: 'p2' };

	for (const m of d.maps) {
		m.actionedBy = swapSlot(m.actionedBy);
		m.protectedBy = swapSlot(m.protectedBy);
		m.winner = swapSlot(m.winner);
	}

	if (d.beatkhana.enabled || d.draftFlow.bkMatchGuid) {
		d.beatkhana.swapSides = !d.beatkhana.swapSides;
	}
	if (d.draftFlow.presetId === 'beatkhana') {
		for (const st of d.draftFlow.steps) {
			st.actor = swapSlot(st.actor);
		}
	} else {
		d.draftFlow.flipped = !d.draftFlow.flipped;
	}
	if (d.draftFlow.bkReplaySignature) {
		if (d.draftFlow.bkReplaySignature.startsWith('p1:')) {
			d.draftFlow.bkReplaySignature = `p2:${d.draftFlow.bkReplaySignature.slice(3)}`;
		} else if (d.draftFlow.bkReplaySignature.startsWith('p2:')) {
			d.draftFlow.bkReplaySignature = `p1:${d.draftFlow.bkReplaySignature.slice(3)}`;
		}
	}

	d.draftFlow.history = d.draftFlow.history.map((h) => ({
		...h,
		actor: swapSlot(h.actor),
		prevActionedBy: swapSlot(h.prevActionedBy),
		prevProtectedBy: swapSlot(h.prevProtectedBy)
	}));
	if (d.lastDraftEvent) {
		d.lastDraftEvent = { ...d.lastDraftEvent, by: swapSlot(d.lastDraftEvent.by) };
	}

	d.mapEnd.currentResult = swapResult(d.mapEnd.currentResult);
	d.mapEnd.history = d.mapEnd.history.map(swapResult);

	[d.gameplay.p1Telemetry, d.gameplay.p2Telemetry] = [
		d.gameplay.p2Telemetry,
		d.gameplay.p1Telemetry
	];
	if (d.gameplay.replaySide === 'left') d.gameplay.replaySide = 'right';
	else if (d.gameplay.replaySide === 'right') d.gameplay.replaySide = 'left';

	if (d.breakTimeout.active && d.breakTimeout.kind === 'team' && d.breakTimeout.callerSlot) {
		d.breakTimeout.callerSlot = swapSlot(d.breakTimeout.callerSlot);
	}
}
