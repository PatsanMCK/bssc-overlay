// @ts-nocheck
import {
	fetchWithTimeout,
	isValidDiscordSnowflake,
	maskSecret,
	readJsonConfigCached,
	writeJsonConfigAtomic
} from './jsonConfigStore.mjs';

const DISCORD_API_BASE = 'https://discord.com/api/v10';
const DISCORD_CONFIG_FILE = 'discord.config.json';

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
	const { config: current } = await readDiscordConfigCached();
	const clearToken = Boolean(next?.clearToken);
	const incomingToken = typeof next?.botToken === 'string' ? next.botToken.trim() : '';
	const resolvedToken = clearToken ? '' : incomingToken || current.botToken;
	const nextChannelId =
		typeof next?.announceChannelId === 'string'
			? next.announceChannelId.trim()
			: current.announceChannelId;

	if (nextChannelId && !isValidDiscordSnowflake(nextChannelId)) {
		throw new Error('Discord channel ID must be a 15–22 digit numeric snowflake');
	}

	const updated = {
		enabled: typeof next?.enabled === 'boolean' ? next.enabled : current.enabled,
		botToken: resolvedToken,
		announceChannelId: nextChannelId
	};

	await writeJsonConfigAtomic(DISCORD_CONFIG_FILE, updated);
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

export async function announceDiscordProtect({ slot, playerName, mapName, mapCode }) {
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

	const who = String(playerName || '').trim() || (slot === 'p2' ? 'P2' : 'P1');
	const map = String(mapName || 'Unknown Map').trim();
	const rawCode = String(mapCode || '').trim();
	const codePart = rawCode && rawCode !== '—' ? ` (${rawCode})` : '';
	const rawContent = `${who} Protected ${map}${codePart}`;
	const content = rawContent.length > 2000 ? `${rawContent.slice(0, 1997)}...` : rawContent;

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
