// @ts-nocheck
import fs from 'node:fs/promises';
import path from 'node:path';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import {
	VoiceConnectionStatus,
	entersState,
	joinVoiceChannel
} from '@discordjs/voice';

const CONFIG_PATH = path.resolve(process.cwd(), 'discord.config.json');
const SPEAK_RELEASE_MS = 220;

function emptyLive(cfg = null) {
	return {
		configured: Boolean(cfg?.botToken && cfg?.channelId),
		enabled: Boolean(cfg?.enabled),
		joinVoice: Boolean(cfg?.joinVoice),
		status: cfg?.enabled && cfg?.botToken && cfg?.channelId ? 'connecting' : 'disabled',
		error: null,
		botTag: null,
		guildId: null,
		guildName: null,
		channelId: cfg?.channelId ? String(cfg.channelId) : null,
		channelName: null,
		members: [],
		updatedAtMs: Date.now()
	};
}

function maskToken(token) {
	const t = String(token || '').trim();
	if (!t) return '';
	if (t.length <= 10) return '••••••••';
	return `${t.slice(0, 6)}••••${t.slice(-4)}`;
}

class DiscordCastersBridge {
	constructor() {
		this.config = {
			enabled: false,
			joinVoice: true,
			botToken: '',
			channelId: ''
		};
		this.configFound = false;
		this.live = emptyLive(this.config);
		this.listeners = new Set();
		this.client = null;
		this.connection = null;
		this.targetChannel = null;
		this.speakingIds = new Set();
		this.releaseTimers = new Map();
		this.rejoinTimer = null;
		this.initPromise = null;
		this.opSeq = 0;
	}

	subscribe(fn) {
		this.listeners.add(fn);
		return () => {
			this.listeners.delete(fn);
		};
	}

	emit() {
		this.live = {
			...this.live,
			updatedAtMs: Date.now()
		};
		for (const fn of this.listeners) {
			try {
				fn(this.live);
			} catch {
				// Ignore listener errors
			}
		}
	}

	getLiveState() {
		return this.live;
	}

	getSanitizedConfig() {
		return {
			enabled: Boolean(this.config.enabled),
			joinVoice: Boolean(this.config.joinVoice),
			channelId: String(this.config.channelId || ''),
			hasToken: Boolean(this.config.botToken),
			tokenMasked: maskToken(this.config.botToken)
		};
	}

	async initFromDisk() {
		if (this.initPromise) return this.initPromise;
		this.initPromise = (async () => {
			try {
				const raw = await fs.readFile(CONFIG_PATH, 'utf8');
				const parsed = JSON.parse(raw);
				this.configFound = true;
				this.config = {
					enabled: Boolean(parsed?.enabled),
					joinVoice: parsed?.joinVoice !== false,
					botToken: String(parsed?.botToken || '').trim(),
					channelId: String(parsed?.channelId || '').trim()
				};
			} catch {
				this.configFound = false;
			}

			if (this.config.enabled && this.config.botToken && this.config.channelId) {
				await this.connect();
			} else {
				this.live = emptyLive(this.config);
				this.emit();
			}
		})();
		return this.initPromise;
	}

	async updateConfig(next) {
		await this.initFromDisk();

		const clearToken = Boolean(next?.clearToken);
		const incomingToken = typeof next?.botToken === 'string' ? next.botToken.trim() : '';
		const resolvedToken = clearToken ? '' : incomingToken || this.config.botToken;
		const resolvedJoinVoice =
			next?.joinVoice !== undefined ? Boolean(next.joinVoice) : Boolean(this.config.joinVoice);

		this.config = {
			enabled: Boolean(next?.enabled),
			joinVoice: resolvedJoinVoice,
			botToken: resolvedToken,
			channelId: String(next?.channelId ?? this.config.channelId ?? '').trim()
		};

		await fs.writeFile(CONFIG_PATH, JSON.stringify(this.config, null, 2), 'utf8');
		this.configFound = true;

		if (this.config.enabled && this.config.botToken && this.config.channelId) {
			await this.connect();
		} else {
			await this.disconnect();
		}
	}

	async setJoinVoice(joinVoice) {
		await this.initFromDisk();
		const wantVoice = Boolean(joinVoice);
		this.config = {
			...this.config,
			enabled: wantVoice ? true : this.config.enabled,
			joinVoice: wantVoice
		};
		await fs.writeFile(CONFIG_PATH, JSON.stringify(this.config, null, 2), 'utf8');
		this.configFound = true;

		if (!wantVoice) {
			this.leaveVoice();
			return;
		}

		if (this.client?.isReady() && this.targetChannel) {
			this.live = {
				...this.live,
				enabled: true,
				joinVoice: true,
				error: null
			};
			this.emit();
			await this.joinAndListen(this.targetChannel, this.opSeq);
			return;
		}

		if (this.config.enabled && this.config.botToken && this.config.channelId) {
			await this.connect();
		}
	}

	leaveVoice() {
		this.clearTimers();
		if (this.connection) {
			try {
				this.connection.destroy();
			} catch {
				// Ignore destroy errors
			}
			this.connection = null;
		}
		this.live = {
			...this.live,
			joinVoice: false,
			status: this.client?.isReady() ? 'ready' : 'disabled',
			error: null
		};
		if (this.targetChannel) {
			this.refreshMembersFromChannel(this.targetChannel);
		} else {
			this.emit();
		}
	}

	async reconnect() {
		await this.initFromDisk();
		if (!this.config.enabled || !this.config.botToken || !this.config.channelId) {
			await this.disconnect();
			return;
		}
		await this.connect();
	}

	clearTimers() {
		if (this.rejoinTimer) {
			clearTimeout(this.rejoinTimer);
			this.rejoinTimer = null;
		}
		for (const timer of this.releaseTimers.values()) {
			clearTimeout(timer);
		}
		this.releaseTimers.clear();
		this.speakingIds.clear();
	}

	async teardownClient() {
		this.clearTimers();
		if (this.connection) {
			try {
				this.connection.destroy();
			} catch {
				// Ignore destroy errors
			}
			this.connection = null;
		}
		this.targetChannel = null;
		if (this.client) {
			try {
				this.client.removeAllListeners();
				await this.client.destroy();
			} catch {
				// Ignore client destroy errors
			}
			this.client = null;
		}
	}

	async disconnect() {
		this.opSeq += 1;
		await this.teardownClient();
		this.live = {
			...emptyLive(this.config),
			status: 'disabled',
			error: null
		};
		this.emit();
	}

	refreshMembersFromChannel(channel) {
		if (!channel || !channel.members) return;
		const botId = this.client?.user?.id ?? null;
		const nextMembers = [];
		const presentIds = new Set();

		for (const member of channel.members.values()) {
			if (member.user?.bot || (botId && member.id === botId)) continue;
			presentIds.add(member.id);
			const voice = member.voice;
			const muted = Boolean(voice?.selfMute || voice?.serverMute || voice?.selfDeaf || voice?.serverDeaf);
			if (muted) {
				this.speakingIds.delete(member.id);
			}
			nextMembers.push({
				id: member.id,
				username: member.user?.username ?? member.id,
				displayName: member.displayName || member.user?.globalName || member.user?.username || member.id,
				avatarUrl: member.displayAvatarURL({ size: 256, extension: 'png' }),
				selfMute: Boolean(voice?.selfMute),
				selfDeaf: Boolean(voice?.selfDeaf),
				serverMute: Boolean(voice?.serverMute),
				serverDeaf: Boolean(voice?.serverDeaf),
				speaking: !muted && this.speakingIds.has(member.id)
			});
		}

		for (const id of [...this.speakingIds]) {
			if (!presentIds.has(id)) {
				this.speakingIds.delete(id);
			}
		}

		nextMembers.sort((a, b) => a.displayName.localeCompare(b.displayName));
		this.live = {
			...this.live,
			members: nextMembers
		};
		this.emit();
	}

	async joinAndListen(channel, seq) {
		if (seq !== this.opSeq) return;
		if (this.connection) {
			try {
				this.connection.destroy();
			} catch {
				// Ignore
			}
			this.connection = null;
		}

		const connection = joinVoiceChannel({
			channelId: channel.id,
			guildId: channel.guild.id,
			adapterCreator: channel.guild.voiceAdapterCreator,
			selfDeaf: false,
			selfMute: true
		});
		this.connection = connection;

		connection.on('error', (err) => {
			if (seq !== this.opSeq) return;
			this.live = {
				...this.live,
				status: 'error',
				error: err instanceof Error ? err.message : 'Discord voice connection error'
			};
			this.emit();
		});

		connection.on(VoiceConnectionStatus.Disconnected, async () => {
			if (seq !== this.opSeq) return;
			try {
				await Promise.race([
					entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
					entersState(connection, VoiceConnectionStatus.Connecting, 5_000)
				]);
			} catch {
				if (seq !== this.opSeq) return;
				try {
					connection.destroy();
				} catch {
					// Ignore
				}
				this.connection = null;
				this.live = {
					...this.live,
					status: 'ready'
				};
				this.emit();
				if (this.rejoinTimer) clearTimeout(this.rejoinTimer);
				this.rejoinTimer = setTimeout(() => {
					if (seq === this.opSeq && this.targetChannel && this.config.enabled) {
						this.joinAndListen(this.targetChannel, seq).catch(() => {});
					}
				}, 3_000);
			}
		});

		try {
			await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
		} catch (err) {
			if (seq !== this.opSeq) return;
			this.live = {
				...this.live,
				status: 'error',
				error:
					err instanceof Error
						? `Voice handshake failed: ${err.message}`
						: 'Voice handshake timed out'
			};
			this.emit();
			return;
		}

		if (seq !== this.opSeq) return;
		this.live = {
			...this.live,
			status: 'voice_connected',
			error: null
		};
		this.emit();

		connection.receiver.speaking.on('start', (userId) => {
			if (seq !== this.opSeq) return;
			if (userId === this.client?.user?.id) return;
			const pending = this.releaseTimers.get(userId);
			if (pending) {
				clearTimeout(pending);
				this.releaseTimers.delete(userId);
			}
			const alreadySpeaking = this.speakingIds.has(userId);
			this.speakingIds.add(userId);
			if (!alreadySpeaking && this.targetChannel) {
				this.refreshMembersFromChannel(this.targetChannel);
			}
		});

		connection.receiver.speaking.on('end', (userId) => {
			if (seq !== this.opSeq) return;
			const existing = this.releaseTimers.get(userId);
			if (existing) clearTimeout(existing);
			const timer = setTimeout(() => {
				this.releaseTimers.delete(userId);
				if (seq !== this.opSeq) return;
				if (this.speakingIds.delete(userId) && this.targetChannel) {
					this.refreshMembersFromChannel(this.targetChannel);
				}
			}, SPEAK_RELEASE_MS);
			this.releaseTimers.set(userId, timer);
		});
	}

	async connect() {
		const seq = ++this.opSeq;
		await this.teardownClient();

		if (!this.config.enabled || !this.config.botToken || !this.config.channelId) {
			this.live = emptyLive(this.config);
			this.emit();
			return;
		}

		this.live = {
			...emptyLive(this.config),
			status: 'connecting',
			error: null
		};
		this.emit();

		const client = new Client({
			intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates]
		});
		this.client = client;

		client.on('error', (err) => {
			if (seq !== this.opSeq) return;
			this.live = {
				...this.live,
				status: 'error',
				error: err instanceof Error ? err.message : 'Discord client error'
			};
			this.emit();
		});

		client.on('voiceStateUpdate', (oldState, newState) => {
			if (seq !== this.opSeq) return;
			const targetId = this.config.channelId;
			if (oldState.channelId !== targetId && newState.channelId !== targetId) return;
			if (this.targetChannel) {
				this.refreshMembersFromChannel(this.targetChannel);
			}
		});

		client.once(Events.ClientReady, async (readyClient) => {
			if (seq !== this.opSeq) return;
			this.live = {
				...this.live,
				botTag: readyClient.user?.tag ?? null,
				status: 'ready',
				error: null
			};
			this.emit();

			try {
				const ch = await readyClient.channels.fetch(this.config.channelId);
				if (seq !== this.opSeq) return;
				if (!ch || !ch.isVoiceBased()) {
					this.live = {
						...this.live,
						status: 'error',
						error: `Channel ${this.config.channelId} is not a voice channel or bot lacks access`
					};
					this.emit();
					return;
				}
				this.targetChannel = ch;
				this.live = {
					...this.live,
					guildId: ch.guild?.id ?? null,
					guildName: ch.guild?.name ?? null,
					channelId: ch.id,
					channelName: ch.name ?? null
				};
				this.refreshMembersFromChannel(ch);
				if (this.config.joinVoice) {
					await this.joinAndListen(ch, seq);
				}
			} catch (err) {
				if (seq !== this.opSeq) return;
				this.live = {
					...this.live,
					status: 'error',
					error: err instanceof Error ? err.message : 'Failed to fetch voice channel'
				};
				this.emit();
			}
		});

		try {
			await client.login(this.config.botToken);
		} catch (err) {
			if (seq !== this.opSeq) return;
			this.live = {
				...this.live,
				status: 'error',
				error: err instanceof Error ? err.message : 'Discord login failed'
			};
			this.emit();
		}
	}
}

export function getDiscordCastersBridge() {
	const g = globalThis;
	if (!g.__bsscDiscordCasters) {
		g.__bsscDiscordCasters = new DiscordCastersBridge();
	}
	return g.__bsscDiscordCasters;
}
