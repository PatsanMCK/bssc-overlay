// @ts-nocheck
import fs from 'node:fs/promises';
import path from 'node:path';

const DISCORD_API_BASE = 'https://discord.com/api/v10';

function getConfigPath() {
	return path.resolve(process.env.BSSC_ROOT_DIR || process.cwd(), 'discord.config.json');
}

function maskToken(token) {
	const t = String(token || '').trim();
	if (!t) return '';
	if (t.length <= 10) return '••••••••';
	return `${t.slice(0, 6)}••••${t.slice(-4)}`;
}

async function readDiscordConfig() {
	try {
		const raw = await fs.readFile(getConfigPath(), 'utf8');
		const parsed = JSON.parse(raw);
		return {
			found: true,
			config: {
				enabled: Boolean(parsed?.enabled),
				botToken: String(parsed?.botToken || '').trim(),
				announceChannelId: String(parsed?.announceChannelId || '').trim()
			}
		};
	} catch {
		return {
			found: false,
			config: {
				enabled: false,
				botToken: '',
				announceChannelId: ''
			}
		};
	}
}

export async function getSanitizedDiscordConfig() {
	const { found, config } = await readDiscordConfig();
	return {
		found,
		config: {
			enabled: config.enabled,
			announceChannelId: config.announceChannelId,
			hasToken: Boolean(config.botToken),
			tokenMasked: maskToken(config.botToken)
		}
	};
}

export async function updateDiscordConfig(next) {
	const { config: current } = await readDiscordConfig();
	const clearToken = Boolean(next?.clearToken);
	const incomingToken = typeof next?.botToken === 'string' ? next.botToken.trim() : '';
	const resolvedToken = clearToken ? '' : incomingToken || current.botToken;

	const updated = {
		enabled: Boolean(next?.enabled),
		botToken: resolvedToken,
		announceChannelId: String(next?.announceChannelId ?? current.announceChannelId ?? '').trim()
	};

	await fs.writeFile(getConfigPath(), JSON.stringify(updated, null, 2), {
		encoding: 'utf8',
		mode: 0o600
	});
	return {
		enabled: updated.enabled,
		announceChannelId: updated.announceChannelId,
		hasToken: Boolean(updated.botToken),
		tokenMasked: maskToken(updated.botToken)
	};
}

export async function verifyDiscordChannel() {
	const { config } = await readDiscordConfig();
	if (!config.botToken) {
		return { ok: false, channelName: null, guildId: null, error: 'Missing bot token' };
	}
	if (!config.announceChannelId) {
		return { ok: false, channelName: null, guildId: null, error: 'Missing text channel ID' };
	}

	try {
		const res = await fetch(`${DISCORD_API_BASE}/channels/${encodeURIComponent(config.announceChannelId)}`, {
			headers: {
				Authorization: `Bot ${config.botToken}`
			}
		});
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
	const { config } = await readDiscordConfig();
	if (!config.enabled || !config.botToken || !config.announceChannelId) {
		return { sent: false, skipped: true, content: null, messageId: null, error: null };
	}

	const who = String(playerName || '').trim() || (slot === 'p2' ? 'P2' : 'P1');
	const map = String(mapName || 'Unknown Map').trim();
	const rawCode = String(mapCode || '').trim();
	const codePart = rawCode && rawCode !== '—' ? ` (${rawCode})` : '';
	const content = `${who} Protected ${map}${codePart}`;

	try {
		const res = await fetch(
			`${DISCORD_API_BASE}/channels/${encodeURIComponent(config.announceChannelId)}/messages`,
			{
				method: 'POST',
				headers: {
					Authorization: `Bot ${config.botToken}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ content, allowed_mentions: { parse: [] } })
			}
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
