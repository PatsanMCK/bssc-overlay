// @ts-nocheck
import fs from 'node:fs/promises';
import path from 'node:path';

const DISCORD_API_BASE = 'https://discord.com/api/v10';
const DYNO_BOT_ID = '155149108183695360';
const POLL_INTERVAL_MS = 2500;

function getConfigPath() {
	return path.resolve(process.env.BSSC_ROOT_DIR || process.cwd(), 'discord.config.json');
}

function getRuntime() {
	if (!globalThis.__bsscDiscordRollRuntime) {
		globalThis.__bsscDiscordRollRuntime = {
			timer: null,
			polling: null,
			getState: () => null,
			initializedChannelId: null,
			baselineMessageId: null,
			matchKey: '',
			rawEntriesByUser: new Map(),
			manualAssignments: new Map(),
			missingContentIntent: false,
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

let discordCfgCache = { mtimeMs: -1, value: null };

async function readDiscordConfig() {
	try {
		const cfgPath = getConfigPath();
		const stat = await fs.stat(cfgPath);
		if (discordCfgCache.value && discordCfgCache.mtimeMs === stat.mtimeMs) {
			return discordCfgCache.value;
		}
		const raw = await fs.readFile(cfgPath, 'utf8');
		const parsed = JSON.parse(raw);
		const value = {
			enabled: Boolean(parsed?.enabled),
			botToken: String(parsed?.botToken || '').trim(),
			announceChannelId: String(parsed?.announceChannelId || '').trim()
		};
		discordCfgCache = { mtimeMs: stat.mtimeMs, value };
		return value;
	} catch {
		discordCfgCache = { mtimeMs: -1, value: null };
		return {
			enabled: false,
			botToken: '',
			announceChannelId: ''
		};
	}
}

function normName(raw) {
	return String(raw || '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
}

function combinedMessageText(msg) {
	const parts = [];
	if (msg?.content) parts.push(String(msg.content));
	if (Array.isArray(msg?.embeds)) {
		for (const emb of msg.embeds) {
			if (emb?.title) parts.push(String(emb.title));
			if (emb?.description) parts.push(String(emb.description));
			if (Array.isArray(emb?.fields)) {
				for (const f of emb.fields) {
					if (f?.name) parts.push(String(f.name));
					if (f?.value) parts.push(String(f.value));
				}
			}
		}
	}
	return parts.join('\n').trim();
}

export function isRollBotMessage(msg) {
	if (!msg?.author?.bot) return false;
	const interactionName = String(msg?.interaction_metadata?.name || msg?.interaction?.name || '')
		.trim()
		.toLowerCase();
	if (interactionName === 'roll') return true;
	const text = combinedMessageText(msg);
	const hasRollPhrase = /\b(?:you\s+)?rolled\b|\broll\s+result\b|\bdice\b/i.test(text);
	if (msg.author.id === DYNO_BOT_ID) return hasRollPhrase;
	const authorName = `${msg.author.username || ''} ${msg.author.global_name || ''}`;
	if (/dyno|roller/i.test(authorName)) return hasRollPhrase;
	return /\b(?:you\s+)?rolled\b/i.test(text);
}

export function extractRoller(msg) {
	const candidates = [
		msg?.interaction_metadata?.user,
		msg?.interaction?.user,
		msg?.mentions?.[0],
		msg?.referenced_message?.author
	];
	for (const u of candidates) {
		const userId = u?.id ? String(u.id).trim() : '';
		if (!userId) continue;
		const mentionObj = Array.isArray(msg?.mentions)
			? msg.mentions.find((m) => String(m?.id || '') === userId)
			: null;
		const username = String(u?.username || mentionObj?.username || userId).trim();
		const displayName = String(
			mentionObj?.member?.nick ||
				u?.global_name ||
				mentionObj?.global_name ||
				username ||
				userId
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

export function extractRollValue(msg) {
	const raw = combinedMessageText(msg);
	if (!raw) return null;

	const interactionName = String(msg?.interaction_metadata?.name || msg?.interaction?.name || '')
		.trim()
		.toLowerCase();

	const cleaned = raw
		.replace(/<@!?\d+>/g, ' ')
		.replace(/<@&\d+>/g, ' ')
		.replace(/<#\d+>/g, ' ')
		.replace(/<a?:\w+:\d+>/g, ' ')
		.replace(/\b\d*d\d+\b/gi, ' ')
		.replace(/\b\d+-sided\b/gi, ' ')
		.replace(/\b\d+\s*-\s*\d+\b/g, ' ');

	const patterns = [
		/\*\*(?<!\d)(\d{1,3})(?!\d)\*\*/,
		/(?:you\s+)?rolled(?:\s+a)?[^\d]{0,16}(?<!\d)(\d{1,3})(?!\d)/i,
		/(?:result|total|outcome|got)[^\d]{0,16}(?<!\d)(\d{1,3})(?!\d)/i,
		...(interactionName === 'roll' ? [/(?<!\d)(\d{1,3})(?!\d)/] : [])
	];

	for (const re of patterns) {
		const m = cleaned.match(re);
		if (!m) continue;
		const val = Number.parseInt(m[1], 10);
		if (Number.isFinite(val) && val >= 1 && val <= 100) {
			return val;
		}
	}
	return null;
}

function matchEntryToPlayer(entry, overlayState, manualAssignments) {
	const p1 = overlayState?.p1;
	const p2 = overlayState?.p2;
	const p1Name = String(p1?.name || '');
	const p2Name = String(p2?.name || '');
	const p1Norm = normName(p1Name);
	const p2Norm = normName(p2Name);
	const p1Raw = p1Name.trim().toLowerCase();
	const p2Raw = p2Name.trim().toLowerCase();

	const manual = manualAssignments.get(entry.userId);
	if (manual) {
		const targetNorm = normName(manual.playerName);
		const targetRaw = String(manual.playerName || '').trim().toLowerCase();
		if ((targetNorm && p1Norm === targetNorm) || (!targetNorm && targetRaw && p1Raw === targetRaw)) {
			return { slot: 'p1', playerName: p1Name, priority: 4 };
		}
		if ((targetNorm && p2Norm === targetNorm) || (!targetNorm && targetRaw && p2Raw === targetRaw)) {
			return { slot: 'p2', playerName: p2Name, priority: 4 };
		}
		if (manual.slot === 'p1' || manual.slot === 'p2') {
			return {
				slot: manual.slot,
				playerName: manual.slot === 'p1' ? p1Name : p2Name,
				priority: 4
			};
		}
	}

	const p1Ids = new Set(Array.isArray(p1?.discordIds) ? p1.discordIds : []);
	const p2Ids = new Set(Array.isArray(p2?.discordIds) ? p2.discordIds : []);
	if (p1Ids.has(entry.userId) && !p2Ids.has(entry.userId)) {
		return { slot: 'p1', playerName: p1Name, priority: 3 };
	}
	if (p2Ids.has(entry.userId) && !p1Ids.has(entry.userId)) {
		return { slot: 'p2', playerName: p2Name, priority: 3 };
	}

	const p1Names = new Set(
		[p1Name, ...(Array.isArray(p1?.discordNames) ? p1.discordNames : [])]
			.map(normName)
			.filter(Boolean)
	);
	const p2Names = new Set(
		[p2Name, ...(Array.isArray(p2?.discordNames) ? p2.discordNames : [])]
			.map(normName)
			.filter(Boolean)
	);

	const eDisplay = normName(entry.displayName);
	const eUser = normName(entry.username);
	const exactP1 = (eDisplay && p1Names.has(eDisplay)) || (eUser && p1Names.has(eUser));
	const exactP2 = (eDisplay && p2Names.has(eDisplay)) || (eUser && p2Names.has(eUser));
	if (exactP1 && !exactP2) return { slot: 'p1', playerName: p1Name, priority: 2 };
	if (exactP2 && !exactP1) return { slot: 'p2', playerName: p2Name, priority: 2 };

	// Unambiguous substring match (length >= 3)
	const candidates = [eDisplay, eUser].filter((s) => s.length >= 3);
	let subP1 = false;
	let subP2 = false;
	for (const c of candidates) {
		for (const n of p1Names) {
			if (n.length >= 3 && (n.includes(c) || c.includes(n))) subP1 = true;
		}
		for (const n of p2Names) {
			if (n.length >= 3 && (n.includes(c) || c.includes(n))) subP2 = true;
		}
	}
	if (subP1 && !subP2) return { slot: 'p1', playerName: p1Name, priority: 1 };
	if (subP2 && !subP1) return { slot: 'p2', playerName: p2Name, priority: 1 };

	return { slot: null, playerName: null, priority: 0 };
}

function broadcastRolls(live) {
	const hub = globalThis.__bsscWsHub;
	if (hub && typeof hub.broadcastDiscordRolls === 'function') {
		hub.broadcastDiscordRolls(live);
	}
}

function recomputeLive(overlayState, configOverride = null, error = null) {
	const runtime = getRuntime();
	const cfg = configOverride || runtime.lastConfig || {
		enabled: false,
		botToken: '',
		announceChannelId: ''
	};

	const entries = [...runtime.rawEntriesByUser.values()]
		.map((rawEntry) => ({
			rawEntry,
			matched: matchEntryToPlayer(rawEntry, overlayState, runtime.manualAssignments)
		}))
		.sort(
			(a, b) =>
				b.matched.priority - a.matched.priority || b.rawEntry.timestampMs - a.rawEntry.timestampMs
		);

	let p1Roll = null;
	let p2Roll = null;
	const unmatched = [];

	for (const { rawEntry, matched } of entries) {
		const item = {
			...rawEntry,
			assignedSlot: matched.slot,
			assignedPlayerName: matched.playerName
		};
		if (matched.slot === 'p1' && !p1Roll) {
			p1Roll = item;
		} else if (matched.slot === 'p2' && !p2Roll) {
			p2Roll = item;
		} else {
			unmatched.push({ ...item, assignedSlot: null, assignedPlayerName: null });
		}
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

	const prevKey = JSON.stringify({ ...runtime.live, updatedAtMs: 0 });
	const nextKey = JSON.stringify({ ...nextLive, updatedAtMs: 0 });
	runtime.live = nextLive;

	if (prevKey !== nextKey) {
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
		runtime.manualAssignments.set(id, { slot, playerName });
	}
	return recomputeLive(state, runtime.lastConfig, runtime.live.error);
}

export function handleOverlayStateForDiscordRolls(nextState, prevState) {
	const runtime = getRuntime();
	const nextMatchKey = String(nextState?.draftFlow?.bkMatchGuid || '');
	if (nextMatchKey && runtime.matchKey && nextMatchKey !== runtime.matchKey) {
		runtime.rawEntriesByUser.clear();
		runtime.manualAssignments.clear();
		runtime.missingContentIntent = false;
	}
	if (nextMatchKey) {
		runtime.matchKey = nextMatchKey;
	}

	const identityChanged =
		!prevState ||
		prevState.p1?.name !== nextState?.p1?.name ||
		prevState.p2?.name !== nextState?.p2?.name ||
		JSON.stringify(prevState.p1?.discordIds ?? []) !==
			JSON.stringify(nextState?.p1?.discordIds ?? []) ||
		JSON.stringify(prevState.p2?.discordIds ?? []) !==
			JSON.stringify(nextState?.p2?.discordIds ?? []);

	if (identityChanged || (nextMatchKey && prevState?.draftFlow?.bkMatchGuid !== nextMatchKey)) {
		recomputeLive(nextState, runtime.lastConfig, runtime.live.error);
	}
}

export async function pollDiscordRollsNow() {
	const runtime = getRuntime();
	if (runtime.polling) return runtime.polling;

	runtime.polling = (async () => {
		const cfg = await readDiscordConfig();
		runtime.lastConfig = cfg;

		if (!cfg.enabled || !cfg.botToken || !cfg.announceChannelId) {
			runtime.initializedChannelId = null;
			runtime.baselineMessageId = null;
			return recomputeLive(runtime.getState?.(), cfg, null);
		}

		try {
			const res = await fetch(
				`${DISCORD_API_BASE}/channels/${encodeURIComponent(cfg.announceChannelId)}/messages?limit=15`,
				{
					headers: {
						Authorization: `Bot ${cfg.botToken}`
					}
				}
			);

			if (!res.ok) {
				const data = await res.json().catch(() => ({}));
				const msg = data?.message
					? `Discord ${res.status}: ${data.message}`
					: `Discord HTTP ${res.status}`;
				return recomputeLive(runtime.getState?.(), cfg, msg);
			}

			const messages = await res.json().catch(() => []);
			if (!Array.isArray(messages)) {
				return recomputeLive(runtime.getState?.(), cfg, null);
			}

			// Messages arrive newest-first. On channel init, establish baseline so old messages aren't replayed.
			if (runtime.initializedChannelId !== cfg.announceChannelId) {
				runtime.initializedChannelId = cfg.announceChannelId;
				runtime.baselineMessageId = messages[0]?.id ? String(messages[0].id) : '0';
				return recomputeLive(runtime.getState?.(), cfg, null);
			}

			const baseline = BigInt(runtime.baselineMessageId || '0');
			const unseen = messages
				.filter((m) => m?.id && BigInt(String(m.id)) > baseline)
				.sort((a, b) => (BigInt(String(a.id)) < BigInt(String(b.id)) ? -1 : 1));

			if (unseen.length === 0 && !runtime.live.error) {
				return runtime.live;
			}

			let matchedAny = false;
			for (const msg of unseen) {
				if (BigInt(String(msg.id)) > BigInt(runtime.baselineMessageId || '0')) {
					runtime.baselineMessageId = String(msg.id);
				}
				if (!isRollBotMessage(msg)) continue;

				const text = combinedMessageText(msg);
				if (!text) {
					runtime.missingContentIntent = true;
					return recomputeLive(
						runtime.getState?.(),
						cfg,
						'Enable Message Content Intent on your Discord bot to read Dyno roll numbers.'
					);
				}

				const value = extractRollValue(msg);
				const roller = extractRoller(msg);
				if (value === null || !roller) continue;

				matchedAny = true;
				runtime.missingContentIntent = false;
				const ts = msg.timestamp ? Date.parse(msg.timestamp) : Date.now();
				runtime.rawEntriesByUser.set(roller.userId, {
					messageId: String(msg.id),
					userId: roller.userId,
					username: roller.username,
					displayName: roller.displayName,
					value,
					timestampMs: Number.isFinite(ts) ? ts : Date.now()
				});
			}

			if (!matchedAny && !runtime.live.error) {
				return runtime.live;
			}

			return recomputeLive(runtime.getState?.(), cfg, null);
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Failed to poll Discord channel';
			return recomputeLive(runtime.getState?.(), cfg, msg);
		}
	})().finally(() => {
		runtime.polling = null;
	});

	return runtime.polling;
}

export function startDiscordRollWatcher(getStateFn) {
	const runtime = getRuntime();
	if (typeof getStateFn === 'function') {
		runtime.getState = getStateFn;
	}
	if (runtime.timer) return;

	pollDiscordRollsNow().catch(() => {});
	runtime.timer = setInterval(() => {
		pollDiscordRollsNow().catch(() => {});
	}, POLL_INTERVAL_MS);
}
