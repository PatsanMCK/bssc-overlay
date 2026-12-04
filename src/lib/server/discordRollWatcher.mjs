// @ts-nocheck
import { readDiscordConfigCached } from './discordAnnouncer.mjs';
import {
	fetchWithTimeout,
	isValidDiscordSnowflake,
	parseRetryAfterSec,
	shallowStringArrayEqual
} from './jsonConfigStore.mjs';

const DISCORD_API_BASE = 'https://discord.com/api/v10';
const DYNO_BOT_ID = '155149108183695360';
const POLL_INTERVAL_MS = 2500;
const MAX_TRACKED_ENTRIES = 64;

function getRuntime() {
	if (!globalThis.__bsscDiscordRollRuntime) {
		globalThis.__bsscDiscordRollRuntime = {
			timer: null,
			polling: null,
			retryAfterUntilMs: 0,
			getState: () => null,
			initializedChannelId: null,
			baselineMessageId: null,
			matchKey: '',
			rawEntriesByUser: new Map(),
			manualAssignments: new Map(),
			manualRev: 0,
			missingContentIntent: false,
			lastSig: '',
			live: {
				enabled: false,
				configured: false,
				status: 'disabled',
				error: null,
				channelId: null,
				p1Roll: null,
				p2Roll: null,
				unmatched: [],
				missingContentIntent: false,
				updatedAtMs: 0
			}
		};
	}
	return globalThis.__bsscDiscordRollRuntime;
}

const normName = (raw) =>
	String(raw || '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');

function combinedMessageText(msg) {
	if (!msg) return '';
	let out = msg.content ? String(msg.content) : '';
	const embeds = msg.embeds;
	if (Array.isArray(embeds)) {
		for (let i = 0; i < embeds.length; i++) {
			const emb = embeds[i];
			if (emb?.title) out += `\n${emb.title}`;
			if (emb?.description) out += `\n${emb.description}`;
			if (Array.isArray(emb?.fields)) {
				for (let j = 0; j < emb.fields.length; j++) {
					const f = emb.fields[j];
					if (f?.name) out += `\n${f.name}`;
					if (f?.value) out += `\n${f.value}`;
				}
			}
		}
	}
	return out.trim();
}

const ROLLED_VERB_RE = /\b(?:you\s+)?rolled\b(?!\s+(?:out|back|over|up|in|into|through)\b)/i;
const ROLL_PHRASE_RE =
	/\b(?:you\s+)?rolled\b(?!\s+(?:out|back|over|up|in|into|through)\b)|\broll\s+result\b|\bdice\b/i;

function isKnownRollBot(msg) {
	if (!msg?.author?.bot) return false;
	if (msg.author.id === DYNO_BOT_ID) return true;
	return /dyno|roller/i.test(`${msg.author.username || ''} ${msg.author.global_name || ''}`);
}

export function isRollBotMessage(msg) {
	if (!msg?.author?.bot) return false;
	const interactionName = String(msg?.interaction_metadata?.name || msg?.interaction?.name || '')
		.trim()
		.toLowerCase();
	if (interactionName === 'roll') return true;
	const text = combinedMessageText(msg);
	return isKnownRollBot(msg) ? ROLL_PHRASE_RE.test(text) : ROLLED_VERB_RE.test(text);
}

export function extractRoller(msg) {
	const candidates = [
		msg?.interaction_metadata?.user,
		msg?.interaction?.user,
		msg?.mentions?.[0],
		msg?.referenced_message?.author
	];
	for (let i = 0; i < candidates.length; i++) {
		const u = candidates[i];
		const userId = u?.id ? String(u.id).trim() : '';
		if (!userId) continue;
		const mentionObj = Array.isArray(msg?.mentions)
			? msg.mentions.find((m) => String(m?.id || '') === userId)
			: null;
		const username = String(u?.username || mentionObj?.username || userId).trim();
		const displayName = String(
			mentionObj?.member?.nick || u?.global_name || mentionObj?.global_name || username || userId
		).trim();
		return { userId, username, displayName };
	}
	const embedMention = combinedMessageText(msg).match(/<@!?(\d{15,22})>/);
	if (embedMention) {
		const userId = embedMention[1];
		return { userId, username: userId, displayName: userId };
	}
	return null;
}

// Single-pass noise stripper: mentions, channels, custom emojis, dice specs (1d100, 100-sided, 1 die),
// numeric ranges (1-100, 1 to 100), ordinals/multipliers (1st, 2nd, 2x), and round/map/game indices
const ROLL_NOISE_RE =
	/<(?:@!?|@&|#)\d+>|<a?:\w+:\d+>|\b\d*d\d+\b|\b\d+[\s-]+sided\b|(?:\*{1,2})?\b\d+\b(?:\*{1,2})?\s+(?:die|dice)\b|\b\d+\s*(?:-|to)\s*\d+\b|\b(?:round|map|game|match|roll|attempt|try)\s*#?\s*\d+\b|#\d+\b|\b\d+(?:st|nd|rd|th|x)\b/gi;

const ROLL_VALUE_PATTERNS = [
	/(?:result|total|outcome|got)[^\d.-]{0,20}(?<![\d.-])(\d{1,3})(?![\d.a-z])/gi,
	/\*\*(?<![\d.-])(\d{1,3})(?![\d.a-z])\*\*/gi,
	/(?:you\s+)?rolled(?:\s+a)?(?!\s+(?:out|back|over|up|in|into|through)\b)[^\d.-]{0,24}(?<![\d.-])(\d{1,3})(?![\d.a-z])/gi
];
const ROLL_FALLBACK_PATTERN = /(?<![\d.-])(\d{1,3})(?![\d.a-z])/gi;

function scanFirst100(text, re) {
	re.lastIndex = 0;
	let m;
	while ((m = re.exec(text)) !== null) {
		const val = Number.parseInt(m[1], 10);
		if (val >= 1 && val <= 100) return val;
	}
	return null;
}

export function extractRollValue(msg) {
	const raw = combinedMessageText(msg);
	if (!raw) return null;
	const cleaned = raw.replace(ROLL_NOISE_RE, ' ');
	for (let i = 0; i < ROLL_VALUE_PATTERNS.length; i++) {
		const hit = scanFirst100(cleaned, ROLL_VALUE_PATTERNS[i]);
		if (hit !== null) return hit;
	}
	const interactionName = String(msg?.interaction_metadata?.name || msg?.interaction?.name || '')
		.trim()
		.toLowerCase();
	return interactionName === 'roll' ? scanFirst100(cleaned, ROLL_FALLBACK_PATTERN) : null;
}

let cachedMatcher = null;

export function compileRollMatcher(overlayState, manualAssignments) {
	const p1 = overlayState?.p1;
	const p2 = overlayState?.p2;
	const p1Name = String(p1?.name || '');
	const p2Name = String(p2?.name || '');
	const p1IdsArr = Array.isArray(p1?.discordIds) ? p1.discordIds : null;
	const p2IdsArr = Array.isArray(p2?.discordIds) ? p2.discordIds : null;
	const p1NamesArr = Array.isArray(p1?.discordNames) ? p1.discordNames : null;
	const p2NamesArr = Array.isArray(p2?.discordNames) ? p2.discordNames : null;

	if (
		cachedMatcher &&
		cachedMatcher.p1Name === p1Name &&
		cachedMatcher.p2Name === p2Name &&
		cachedMatcher.p1IdsRef === p1IdsArr &&
		cachedMatcher.p2IdsRef === p2IdsArr &&
		cachedMatcher.p1NamesRef === p1NamesArr &&
		cachedMatcher.p2NamesRef === p2NamesArr &&
		cachedMatcher.manualRef === manualAssignments &&
		cachedMatcher.manualSize === (manualAssignments ? manualAssignments.size : 0) &&
		cachedMatcher.manualRev === (manualAssignments?.__rev ?? 0)
	) {
		return cachedMatcher.fn;
	}

	const p1Norm = normName(p1Name);
	const p2Norm = normName(p2Name);
	const p1Raw = p1Name.trim().toLowerCase();
	const p2Raw = p2Name.trim().toLowerCase();

	const p1Ids = new Set(p1IdsArr || []);
	const p2Ids = new Set(p2IdsArr || []);

	const buildSide = (baseName, extraArr) => {
		const rawSet = new Set();
		const normSet = new Set();
		const subList = [];
		const push = (val) => {
			const r = String(val || '').trim().toLowerCase();
			if (!r) return;
			rawSet.add(r);
			const n = normName(r);
			if (n && !normSet.has(n)) {
				normSet.add(n);
				if (n.length >= 3) subList.push(n);
			}
		};
		push(baseName);
		if (extraArr) for (let i = 0; i < extraArr.length; i++) push(extraArr[i]);
		return { rawSet, normSet, subList };
	};

	const s1 = buildSide(p1Name, p1NamesArr);
	const s2 = buildSide(p2Name, p2NamesArr);
	const hasManual = Boolean(manualAssignments && manualAssignments.size > 0);

	const P1_P3 = { slot: 'p1', playerName: p1Name, priority: 3 };
	const P2_P3 = { slot: 'p2', playerName: p2Name, priority: 3 };
	const P1_P2 = { slot: 'p1', playerName: p1Name, priority: 2 };
	const P2_P2 = { slot: 'p2', playerName: p2Name, priority: 2 };
	const P1_P1 = { slot: 'p1', playerName: p1Name, priority: 1 };
	const P2_P1 = { slot: 'p2', playerName: p2Name, priority: 1 };
	const NONE = { slot: null, playerName: null, priority: 0 };

	const fn = (entry) => {
		const uid = entry.userId;
		if (hasManual) {
			const manual = manualAssignments.get(uid);
			if (manual) {
				const targetNorm = normName(manual.playerName);
				const targetRaw = String(manual.playerName || '').trim().toLowerCase();
				if ((targetNorm && p1Norm === targetNorm) || (!targetNorm && targetRaw && p1Raw === targetRaw)) {
					return { slot: 'p1', playerName: p1Name, priority: 4 };
				}
				if ((targetNorm && p2Norm === targetNorm) || (!targetNorm && targetRaw && p2Raw === targetRaw)) {
					return { slot: 'p2', playerName: p2Name, priority: 4 };
				}
				if (!targetRaw && (manual.slot === 'p1' || manual.slot === 'p2')) {
					return { slot: manual.slot, playerName: manual.slot === 'p1' ? p1Name : p2Name, priority: 4 };
				}
			}
		}

		const inP1 = p1Ids.has(uid);
		const inP2 = p2Ids.has(uid);
		if (inP1 && !inP2) return P1_P3;
		if (inP2 && !inP1) return P2_P3;

		const eDisplayRaw = String(entry.displayName || '').trim().toLowerCase();
		const eUserRaw = String(entry.username || '').trim().toLowerCase();
		const eDisplay = eDisplayRaw ? normName(eDisplayRaw) : '';
		const eUser = eUserRaw ? (eUserRaw === eDisplayRaw ? eDisplay : normName(eUserRaw)) : '';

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
				if (n.includes(c) || c.includes(n)) { subP1 = true; break; }
			}
			for (let i = 0; i < s2.subList.length; i++) {
				const n = s2.subList[i];
				if (n.includes(c) || c.includes(n)) { subP2 = true; break; }
			}
		};
		checkCand(eDisplay);
		if (eUser !== eDisplay) checkCand(eUser);
		if (subP1 && !subP2) return P1_P1;
		if (subP2 && !subP1) return P2_P1;

		return NONE;
	};

	cachedMatcher = {
		p1Name,
		p2Name,
		p1IdsRef: p1IdsArr,
		p2IdsRef: p2IdsArr,
		p1NamesRef: p1NamesArr,
		p2NamesRef: p2NamesArr,
		manualRef: manualAssignments,
		manualSize: manualAssignments ? manualAssignments.size : 0,
		manualRev: manualAssignments?.__rev ?? 0,
		fn
	};
	return fn;
}

export function matchEntryToPlayer(entry, overlayState, manualAssignments) {
	return compileRollMatcher(overlayState, manualAssignments)(entry);
}

function broadcastRolls(live) {
	globalThis.__bsscWsHub?.broadcastDiscordRolls?.(live);
}

function rollsSignature(live) {
	const entrySig = (e) =>
		e ? `${e.messageId}:${e.userId}:${e.value}:${e.assignedSlot}:${e.assignedPlayerName || ''}` : '';
	return `${live.enabled ? 1 : 0}|${live.configured ? 1 : 0}|${live.status}|${live.error || ''}|${live.channelId || ''}|${live.missingContentIntent ? 1 : 0}|${entrySig(live.p1Roll)}|${entrySig(live.p2Roll)}|${live.unmatched.map(entrySig).join(',')}`;
}

function recomputeLive(overlayState, configOverride = null, error = null) {
	const runtime = getRuntime();
	const cfg = configOverride || runtime.lastConfig || { enabled: false, botToken: '', announceChannelId: '' };
	const matchFn = compileRollMatcher(overlayState, runtime.manualAssignments);

	const entries = [...runtime.rawEntriesByUser.values()]
		.map((rawEntry) => ({ rawEntry, matched: matchFn(rawEntry) }))
		.sort((a, b) => b.matched.priority - a.matched.priority || b.rawEntry.timestampMs - a.rawEntry.timestampMs);

	let p1Roll = null;
	let p2Roll = null;
	const unmatched = [];

	for (const { rawEntry, matched } of entries) {
		const item = { ...rawEntry, assignedSlot: matched.slot, assignedPlayerName: matched.playerName };
		if (matched.slot === 'p1' && !p1Roll) p1Roll = item;
		else if (matched.slot === 'p2' && !p2Roll) p2Roll = item;
		else unmatched.push({ ...item, assignedSlot: null, assignedPlayerName: null });
	}

	const configured = Boolean(cfg.botToken && cfg.announceChannelId);
	const status = !cfg.enabled || !configured ? 'disabled' : error ? 'error' : 'watching';
	const nextLive = {
		enabled: Boolean(cfg.enabled),
		configured,
		status,
		error,
		channelId: cfg.announceChannelId || null,
		p1Roll,
		p2Roll,
		unmatched,
		missingContentIntent: Boolean(runtime.missingContentIntent),
		updatedAtMs: Date.now()
	};

	const nextSig = rollsSignature(nextLive);
	runtime.live = nextLive;
	if (runtime.lastSig !== nextSig) {
		runtime.lastSig = nextSig;
		broadcastRolls(nextLive);
	}
	return nextLive;
}

export function getDiscordRollsLive() {
	return getRuntime().live;
}

export function clearDiscordRolls() {
	const runtime = getRuntime();
	runtime.rawEntriesByUser.clear();
	runtime.manualAssignments.clear();
	runtime.manualAssignments.__rev = (runtime.manualAssignments.__rev || 0) + 1;
	runtime.missingContentIntent = false;
	return recomputeLive(runtime.getState?.(), runtime.lastConfig, null);
}

export function assignDiscordRoll(userId, slot, explicitPlayerName = null) {
	const runtime = getRuntime();
	const id = String(userId || '').trim();
	if (!id) return runtime.live;
	const state = runtime.getState?.();
	if (slot !== 'p1' && slot !== 'p2') {
		runtime.manualAssignments.delete(id);
	} else {
		const fallbackName = slot === 'p1' ? state?.p1?.name : state?.p2?.name;
		const playerName = String(explicitPlayerName || fallbackName || '').trim() || null;
		if (runtime.manualAssignments.size >= MAX_TRACKED_ENTRIES && !runtime.manualAssignments.has(id)) {
			const oldest = runtime.manualAssignments.keys().next().value;
			if (oldest) runtime.manualAssignments.delete(oldest);
		}
		runtime.manualAssignments.set(id, { slot, playerName });
	}
	runtime.manualAssignments.__rev = (runtime.manualAssignments.__rev || 0) + 1;
	return recomputeLive(state, runtime.lastConfig, runtime.live.error);
}

export function handleOverlayStateForDiscordRolls(nextState, prevState) {
	const runtime = getRuntime();
	const nextMatchKey = String(nextState?.draftFlow?.bkMatchGuid || '');
	if (nextMatchKey && runtime.matchKey && nextMatchKey !== runtime.matchKey) {
		runtime.rawEntriesByUser.clear();
		runtime.manualAssignments.clear();
		runtime.manualAssignments.__rev = (runtime.manualAssignments.__rev || 0) + 1;
		runtime.missingContentIntent = false;
	}
	if (nextMatchKey) runtime.matchKey = nextMatchKey;

	const identityChanged =
		!prevState ||
		prevState.p1?.name !== nextState?.p1?.name ||
		prevState.p2?.name !== nextState?.p2?.name ||
		!shallowStringArrayEqual(prevState.p1?.discordIds, nextState?.p1?.discordIds) ||
		!shallowStringArrayEqual(prevState.p2?.discordIds, nextState?.p2?.discordIds) ||
		!shallowStringArrayEqual(prevState.p1?.discordNames, nextState?.p1?.discordNames) ||
		!shallowStringArrayEqual(prevState.p2?.discordNames, nextState?.p2?.discordNames);

	if (identityChanged || (nextMatchKey && prevState?.draftFlow?.bkMatchGuid !== nextMatchKey)) {
		recomputeLive(nextState, runtime.lastConfig, runtime.live.error);
	}
}

const isNumericId = (v) => /^\d+$/.test(String(v || ''));

export async function pollDiscordRollsNow() {
	const runtime = getRuntime();
	if (runtime.polling) return runtime.polling;

	runtime.polling = (async () => {
		const { config: cfg } = await readDiscordConfigCached();
		runtime.lastConfig = cfg;

		if (!cfg.enabled || !cfg.botToken || !cfg.announceChannelId) {
			runtime.initializedChannelId = null;
			runtime.baselineMessageId = null;
			if (
				runtime.live.status === 'disabled' &&
				!runtime.live.enabled &&
				!runtime.live.error &&
				runtime.live.configured === Boolean(cfg.botToken && cfg.announceChannelId)
			) {
				return runtime.live;
			}
			return recomputeLive(runtime.getState?.(), cfg, null);
		}
		if (!isValidDiscordSnowflake(cfg.announceChannelId)) {
			return recomputeLive(runtime.getState?.(), cfg, 'Invalid Discord channel ID');
		}
		if (Date.now() < runtime.retryAfterUntilMs) return runtime.live;

		try {
			const hasBaseline =
				runtime.initializedChannelId === cfg.announceChannelId &&
				isNumericId(runtime.baselineMessageId) &&
				runtime.baselineMessageId !== '0';
			const query = hasBaseline
				? `after=${encodeURIComponent(runtime.baselineMessageId)}&limit=100`
				: 'limit=15';

			const res = await fetchWithTimeout(
				`${DISCORD_API_BASE}/channels/${cfg.announceChannelId}/messages?${query}`,
				{ headers: { Authorization: `Bot ${cfg.botToken}` } },
				8_000
			);

			if (res.status === 429) {
				const retrySec = parseRetryAfterSec(res.headers.get('retry-after'), 3, 120, 10);
				runtime.retryAfterUntilMs = Date.now() + retrySec * 1000;
				return recomputeLive(runtime.getState?.(), cfg, `Discord rate limited. Retrying in ${retrySec}s.`);
			}
			if (!res.ok) {
				const data = await res.json().catch(() => ({}));
				return recomputeLive(
					runtime.getState?.(),
					cfg,
					data?.message ? `Discord ${res.status}: ${data.message}` : `Discord HTTP ${res.status}`
				);
			}

			const messages = await res.json().catch(() => []);
			if (!Array.isArray(messages)) return recomputeLive(runtime.getState?.(), cfg, null);

			if (runtime.initializedChannelId !== cfg.announceChannelId) {
				runtime.initializedChannelId = cfg.announceChannelId;
				runtime.baselineMessageId = isNumericId(messages[0]?.id) ? String(messages[0].id) : '0';
				return recomputeLive(runtime.getState?.(), cfg, null);
			}

			const baseline = BigInt(isNumericId(runtime.baselineMessageId) ? runtime.baselineMessageId : '0');
			const unseen = messages
				.filter((m) => isNumericId(m?.id) && BigInt(String(m.id)) > baseline)
				.sort((a, b) => (BigInt(String(a.id)) < BigInt(String(b.id)) ? -1 : 1));

			if (unseen.length === 0 && !runtime.live.error) return runtime.live;

			let matchedAny = false;
			let sawEmptyBotRoll = false;
			for (const msg of unseen) {
				const msgId = String(msg.id);
				if (BigInt(msgId) > BigInt(isNumericId(runtime.baselineMessageId) ? runtime.baselineMessageId : '0')) {
					runtime.baselineMessageId = msgId;
				}

				const text = combinedMessageText(msg);
				const interactionName = String(msg?.interaction_metadata?.name || msg?.interaction?.name || '')
					.trim()
					.toLowerCase();
				const hasMedia =
					(Array.isArray(msg?.attachments) && msg.attachments.length > 0) ||
					(Array.isArray(msg?.sticker_items) && msg.sticker_items.length > 0);
				if (!text && !hasMedia && (interactionName === 'roll' || isKnownRollBot(msg))) {
					sawEmptyBotRoll = true;
					continue;
				}

				if (!isRollBotMessage(msg)) continue;
				const value = extractRollValue(msg);
				const roller = extractRoller(msg);
				if (value === null || !roller) continue;

				matchedAny = true;
				runtime.missingContentIntent = false;
				const ts = msg.timestamp ? Date.parse(msg.timestamp) : Date.now();
				if (runtime.rawEntriesByUser.size >= MAX_TRACKED_ENTRIES && !runtime.rawEntriesByUser.has(roller.userId)) {
					const oldest = runtime.rawEntriesByUser.keys().next().value;
					if (oldest) runtime.rawEntriesByUser.delete(oldest);
				}
				runtime.rawEntriesByUser.set(roller.userId, {
					messageId: msgId,
					userId: roller.userId,
					username: roller.username,
					displayName: roller.displayName,
					value,
					timestampMs: Number.isFinite(ts) ? ts : Date.now()
				});
			}

			if (sawEmptyBotRoll && !matchedAny) {
				runtime.missingContentIntent = true;
				return recomputeLive(
					runtime.getState?.(),
					cfg,
					'Enable Message Content Intent on your Discord bot to read Dyno roll numbers.'
				);
			}
			if (!matchedAny && !runtime.live.error) return runtime.live;
			return recomputeLive(runtime.getState?.(), cfg, null);
		} catch (err) {
			return recomputeLive(
				runtime.getState?.(),
				cfg,
				err instanceof Error ? err.message : 'Failed to poll Discord channel'
			);
		}
	})().finally(() => {
		runtime.polling = null;
	});

	return runtime.polling;
}

export function startDiscordRollWatcher(getStateFn) {
	const runtime = getRuntime();
	if (typeof getStateFn === 'function') runtime.getState = getStateFn;
	if (runtime.timer) return;
	pollDiscordRollsNow().catch(() => {});
	runtime.timer = setInterval(() => {
		pollDiscordRollsNow().catch(() => {});
	}, POLL_INTERVAL_MS);
	runtime.timer.unref?.();
}

export function stopDiscordRollWatcher() {
	const runtime = getRuntime();
	if (runtime.timer) {
		clearInterval(runtime.timer);
		runtime.timer = null;
	}
}
