// @ts-nocheck
import {
	fetchWithTimeout,
	isValidDiscordSnowflake,
	maskSecret,
	readJsonConfigCached,
	updateJsonConfigAtomic
} from './jsonConfigStore.mjs';

const DISCORD_API_BASE = 'https://discord.com/api/v10';
const DISCORD_CONFIG_FILE = 'discord.config.json';

export function escapeDiscordMarkdown(raw) {
	return String(raw ?? '')
		.replace(/[\r\n]+/g, ' ')
		.replace(/([\\*_`~|<>\[\]()])/g, '\\$1')
		.trim();
}

export function normalizeDiscordConfig(parsed) {
	return {
		enabled: Boolean(parsed?.enabled),
		botToken: String(parsed?.botToken || '').trim(),
		announceChannelId: String(parsed?.announceChannelId || '').trim()
	};
}

export async function readDiscordConfigCached() {
	return readJsonConfigCached(DISCORD_CONFIG_FILE, normalizeDiscordConfig);
}

export async function getSanitizedDiscordConfig() {
	const { found, config } = await readDiscordConfigCached();
	return {
		found,
		config: {
			enabled: config.enabled,
			announceChannelId: config.announceChannelId,
			hasToken: Boolean(config.botToken),
			tokenMasked: maskSecret(config.botToken)
		}
	};
}

export async function updateDiscordConfig(next) {
	const clearToken = Boolean(next?.clearToken);
	const incomingToken = typeof next?.botToken === 'string' ? next.botToken.trim() : '';

	const updated = await updateJsonConfigAtomic(DISCORD_CONFIG_FILE, normalizeDiscordConfig, (current) => {
		const resolvedToken = clearToken ? '' : incomingToken || current.botToken;
		const nextChannelId =
			typeof next?.announceChannelId === 'string'
				? next.announceChannelId.trim()
				: current.announceChannelId;

		if (nextChannelId && !isValidDiscordSnowflake(nextChannelId)) {
			throw new Error('Discord channel ID must be a 15–22 digit numeric snowflake');
		}

		return {
			enabled: typeof next?.enabled === 'boolean' ? next.enabled : current.enabled,
			botToken: resolvedToken,
			announceChannelId: nextChannelId
		};
	});

	return {
		enabled: updated.enabled,
		announceChannelId: updated.announceChannelId,
		hasToken: Boolean(updated.botToken),
		tokenMasked: maskSecret(updated.botToken)
	};
}

export async function verifyDiscordChannel(preloadedConfig = null) {
	const config = preloadedConfig || (await readDiscordConfigCached()).config;
	if (!config.botToken) {
		return { ok: false, channelName: null, guildId: null, error: 'Missing bot token' };
	}
	if (!config.announceChannelId) {
		return { ok: false, channelName: null, guildId: null, error: 'Missing text channel ID' };
	}
	if (!isValidDiscordSnowflake(config.announceChannelId)) {
		return { ok: false, channelName: null, guildId: null, error: 'Invalid Discord channel ID' };
	}

	try {
		const res = await fetchWithTimeout(
			`${DISCORD_API_BASE}/channels/${config.announceChannelId}`,
			{ headers: { Authorization: `Bot ${config.botToken}` } },
			10_000
		);
		const data = await res.json().catch(() => ({}));
		if (!res.ok) {
			return {
				ok: false,
				channelName: null,
				guildId: null,
				error: data?.message ? `Discord ${res.status}: ${data.message}` : `Discord HTTP ${res.status}`
			};
		}
		return {
			ok: true,
			channelName: data?.name ? String(data.name) : config.announceChannelId,
			guildId: data?.guild_id ? String(data.guild_id) : null,
			error: null
		};
	} catch (err) {
		return {
			ok: false,
			channelName: null,
			guildId: null,
			error: err instanceof Error ? err.message : 'Failed to reach Discord API'
		};
	}
}

async function postDiscordChannelMessage(rawContent) {
	const { config } = await readDiscordConfigCached();
	if (!config.enabled || !config.botToken || !config.announceChannelId) {
		return { sent: false, skipped: true, content: null, messageId: null, error: null };
	}
	if (!isValidDiscordSnowflake(config.announceChannelId)) {
		return {
			sent: false,
			skipped: false,
			content: null,
			messageId: null,
			error: 'Invalid Discord channel ID'
		};
	}

	const text = String(rawContent || '').trim();
	if (!text) return { sent: false, skipped: true, content: null, messageId: null, error: null };
	const content = text.length > 2000 ? `${text.slice(0, 1997)}...` : text;

	try {
		const res = await fetchWithTimeout(
			`${DISCORD_API_BASE}/channels/${config.announceChannelId}/messages`,
			{
				method: 'POST',
				headers: {
					Authorization: `Bot ${config.botToken}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ content, allowed_mentions: { parse: [] } })
			},
			10_000
		);
		const data = await res.json().catch(() => ({}));
		if (!res.ok) {
			return {
				sent: false,
				skipped: false,
				content,
				messageId: null,
				error: data?.message ? `Discord ${res.status}: ${data.message}` : `Discord HTTP ${res.status}`
			};
		}
		return {
			sent: true,
			skipped: false,
			content,
			messageId: data?.id ? String(data.id) : null,
			error: null
		};
	} catch (err) {
		return {
			sent: false,
			skipped: false,
			content,
			messageId: null,
			error: err instanceof Error ? err.message : 'Failed to send Discord message'
		};
	}
}

export async function announceDiscordProtect({ slot, playerName, mapName, mapCode }) {
	const who = escapeDiscordMarkdown(playerName) || (slot === 'p2' ? 'P2' : 'P1');
	const map = escapeDiscordMarkdown(mapName) || 'Unknown Map';
	const rawCode = escapeDiscordMarkdown(mapCode);
	const codePart = rawCode && rawCode !== '—' ? ` (${rawCode})` : '';
	return postDiscordChannelMessage(`${who} Protected ${map}${codePart}`);
}

export async function announceDiscordProtectReminder({ team1Name, team2Name }) {
	const t1 = escapeDiscordMarkdown(team1Name) || 'Team 1';
	const t2 = escapeDiscordMarkdown(team2Name) || 'Team 2';
	return postDiscordChannelMessage(
		`**Team 1 Selected: ${t1}** (Team 2: ${t2}) — **Don't forget your Protects!**`
	);
}

function getAnnouncerRuntime() {
	if (!globalThis.__bsscDiscordAnnouncerRuntime) {
		globalThis.__bsscDiscordAnnouncerRuntime = { lastAnnouncedKey: null };
	}
	return globalThis.__bsscDiscordAnnouncerRuntime;
}

export function handleOverlayStateForDiscordAnnouncer(nextState, prevState) {
	if (!nextState || !prevState) return;
	const nextEv = nextState.lastSideSelectEvent;
	if (!nextEv || typeof nextEv !== 'object' || typeof nextEv.seq !== 'number' || nextEv.seq <= 0) return;
	// Never spam Discord when the operator manually triggers or replays the reveal animation
	if (nextEv.source === 'manual') return;
	const prevSeq =
		prevState?.lastSideSelectEvent && typeof prevState.lastSideSelectEvent.seq === 'number'
			? prevState.lastSideSelectEvent.seq
			: 0;
	if (nextEv.seq <= prevSeq) return;

	const isP2Team1 = nextEv.winnerSlot === 'p2';
	const team1Name = isP2Team1
		? (nextEv.p2Name || nextState.p2?.name || 'Team 1')
		: (nextEv.p1Name || nextState.p1?.name || 'Team 1');
	const team2Name = isP2Team1
		? (nextEv.p1Name || nextState.p1?.name || 'Team 2')
		: (nextEv.p2Name || nextState.p2?.name || 'Team 2');

	const matchGuid = String(nextState.draftFlow?.bkMatchGuid || '');
	const dedupKey = `${matchGuid}:${nextEv.seq}:${team1Name}:${team2Name}`;
	const runtime = getAnnouncerRuntime();
	if (runtime.lastAnnouncedKey === dedupKey) return;
	runtime.lastAnnouncedKey = dedupKey;

	announceDiscordProtectReminder({ team1Name, team2Name }).catch((err) => {
		console.error('[BSSC Discord] Failed to post protect reminder:', err);
	});
}
