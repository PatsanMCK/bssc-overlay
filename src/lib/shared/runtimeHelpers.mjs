// @ts-nocheck

/**
 * Unified secret stripper for BeatKhana runtime credentials.
 * Returns the original object reference when already clean (zero-alloc fast path).
 */
export function stripBeatKhanaSecrets(rawState) {
	if (!rawState || typeof rawState !== 'object' || Array.isArray(rawState)) return rawState;
	const bk = rawState.beatkhana;
	if (!bk || typeof bk !== 'object' || Array.isArray(bk)) return rawState;

	const hasAuthToken =
		Boolean(bk.authToken) || (bk.hasAuthToken === false ? false : Boolean(bk.hasAuthToken));
	const hasRefreshToken =
		Boolean(bk.refreshToken) ||
		(bk.hasRefreshToken === false ? false : Boolean(bk.hasRefreshToken));
	const hasClientSecret =
		Boolean(bk.oauthClientSecret) ||
		(bk.hasClientSecret === false ? false : Boolean(bk.hasClientSecret));

	if (
		!bk.authToken &&
		!bk.refreshToken &&
		!bk.oauthClientSecret &&
		bk.hasAuthToken === hasAuthToken &&
		bk.hasRefreshToken === hasRefreshToken &&
		bk.hasClientSecret === hasClientSecret
	) {
		return rawState;
	}

	return {
		...rawState,
		beatkhana: {
			...bk,
			hasAuthToken,
			hasRefreshToken,
			hasClientSecret,
			authToken: '',
			refreshToken: '',
			oauthClientSecret: ''
		}
	};
}

/**
 * Normalize a player/Discord name for fuzzy matching.
 * Preserves Unicode letters/digits (e.g. Japanese, Cyrillic) while stripping punctuation and whitespace.
 */
export function normDiscordName(raw) {
	return String(raw ?? '')
		.normalize('NFKC')
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * Weak-aware RFC 9110 ETag matcher for If-None-Match headers.
 */
export function etagMatches(header, etag) {
	if (!header || !etag) return false;
	const trimmed = String(header).trim();
	if (trimmed === '*') return true;
	const stripWeak = (v) => v.trim().replace(/^W\//i, '');
	const target = stripWeak(String(etag));
	return trimmed.split(',').some((part) => stripWeak(part) === target);
}

/**
 * Build a compiled matcher for Discord roll entries against P1/P2 overlay identities and manual assignments.
 * @param {any} p1
 * @param {any} p2
 * @param {Map<string, any> | null} [manualAssignments]
 */
export function createRollMatcher(p1, p2, manualAssignments = null) {
	const p1Name = String(p1?.name || '');
	const p2Name = String(p2?.name || '');
	const p1Norm = normDiscordName(p1Name);
	const p2Norm = normDiscordName(p2Name);
	const p1Raw = p1Name.trim().toLowerCase();
	const p2Raw = p2Name.trim().toLowerCase();

	const p1Ids = new Set(Array.isArray(p1?.discordIds) ? p1.discordIds : []);
	const p2Ids = new Set(Array.isArray(p2?.discordIds) ? p2.discordIds : []);

	const buildSide = (baseName, extraArr) => {
		const rawSet = new Set();
		const normSet = new Set();
		const subList = [];
		const push = (val) => {
			const r = String(val || '').trim().toLowerCase();
			if (!r) return;
			rawSet.add(r);
			const n = normDiscordName(r);
			if (n && !normSet.has(n)) {
				normSet.add(n);
				if (n.length >= 3) subList.push(n);
			}
		};
		push(baseName);
		if (Array.isArray(extraArr)) {
			for (let i = 0; i < extraArr.length; i++) push(extraArr[i]);
		}
		return { rawSet, normSet, subList };
	};

	const s1 = buildSide(p1Name, p1?.discordNames);
	const s2 = buildSide(p2Name, p2?.discordNames);
	const hasManual = Boolean(manualAssignments && manualAssignments.size > 0);

	const P1_P3 = { slot: 'p1', playerName: p1Name, priority: 3 };
	const P2_P3 = { slot: 'p2', playerName: p2Name, priority: 3 };
	const P1_P2 = { slot: 'p1', playerName: p1Name, priority: 2 };
	const P2_P2 = { slot: 'p2', playerName: p2Name, priority: 2 };
	const P1_P1 = { slot: 'p1', playerName: p1Name, priority: 1 };
	const P2_P1 = { slot: 'p2', playerName: p2Name, priority: 1 };
	const NONE = { slot: null, playerName: null, priority: 0 };

	return (entry) => {
		const uid = entry?.userId;
		if (hasManual && uid) {
			const manual = manualAssignments.get(uid);
			if (manual) {
				const targetNorm = normDiscordName(manual.playerName);
				const targetRaw = String(manual.playerName || '').trim().toLowerCase();
				const matchP1Raw = Boolean(targetRaw) && p1Raw === targetRaw;
				const matchP2Raw = Boolean(targetRaw) && p2Raw === targetRaw;
				// If exact raw name uniquely identifies one side, honor it (even across P1<->P2 swap)
				if (matchP1Raw && !matchP2Raw) return { slot: 'p1', playerName: p1Name, priority: 4 };
				if (matchP2Raw && !matchP1Raw) return { slot: 'p2', playerName: p2Name, priority: 4 };
				const matchP1Norm = Boolean(targetNorm) && p1Norm === targetNorm;
				const matchP2Norm = Boolean(targetNorm) && p2Norm === targetNorm;
				// If normalized name uniquely identifies one side, follow that player across swaps
				if (matchP1Norm && !matchP2Norm) return { slot: 'p1', playerName: p1Name, priority: 4 };
				if (matchP2Norm && !matchP1Norm) return { slot: 'p2', playerName: p2Name, priority: 4 };
				// Ambiguous normalized name (e.g. Player_1 vs Player-1) or empty name: honor explicit slot
				if (manual.slot === 'p1' || manual.slot === 'p2') {
					return { slot: manual.slot, playerName: manual.slot === 'p1' ? p1Name : p2Name, priority: 4 };
				}
			}
		}

		const inP1 = Boolean(uid) && p1Ids.has(uid);
		const inP2 = Boolean(uid) && p2Ids.has(uid);
		if (inP1 && !inP2) return P1_P3;
		if (inP2 && !inP1) return P2_P3;

		const eDisplayRaw = String(entry?.displayName || '').trim().toLowerCase();
		const eUserRaw = String(entry?.username || '').trim().toLowerCase();
		const eDisplay = eDisplayRaw ? normDiscordName(eDisplayRaw) : '';
		const eUser = eUserRaw ? (eUserRaw === eDisplayRaw ? eDisplay : normDiscordName(eUserRaw)) : '';

		const exactP1 =
			(eDisplay !== '' && s1.normSet.has(eDisplay)) ||
			(eUser !== '' && s1.normSet.has(eUser)) ||
			(eDisplay === '' && eDisplayRaw !== '' && s1.rawSet.has(eDisplayRaw)) ||
			(eUser === '' && eUserRaw !== '' && s1.rawSet.has(eUserRaw));
		const exactP2 =
			(eDisplay !== '' && s2.normSet.has(eDisplay)) ||
			(eUser !== '' && s2.normSet.has(eUser)) ||
			(eDisplay === '' && eDisplayRaw !== '' && s2.rawSet.has(eDisplayRaw)) ||
			(eUser === '' && eUserRaw !== '' && s2.rawSet.has(eUserRaw));
		if (exactP1 && !exactP2) return P1_P2;
		if (exactP2 && !exactP1) return P2_P2;

		let subP1 = false;
		let subP2 = false;
		const checkCand = (c) => {
			if (c.length < 3) return;
			for (let i = 0; i < s1.subList.length; i++) {
				const n = s1.subList[i];
				if (n.includes(c) || c.includes(n)) {
					subP1 = true;
					break;
				}
			}
			for (let i = 0; i < s2.subList.length; i++) {
				const n = s2.subList[i];
				if (n.includes(c) || c.includes(n)) {
					subP2 = true;
					break;
				}
			}
		};
		checkCand(eDisplay);
		if (eUser !== eDisplay) checkCand(eUser);
		if (subP1 && !subP2) return P1_P1;
		if (subP2 && !subP1) return P2_P1;

		return NONE;
	};
}
