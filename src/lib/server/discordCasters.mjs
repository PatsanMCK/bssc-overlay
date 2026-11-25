// @ts-nocheck
import fs from 'node:fs/promises';
import path from 'node:path';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import {
	EndBehaviorType,
	VoiceConnectionStatus,
	entersState,
	joinVoiceChannel
} from '@discordjs/voice';
import OpusScript from 'opusscript';

const CONFIG_PATH = path.resolve(process.cwd(), 'discord.config.json');
const SPEAK_RELEASE_MS = 220;
const AUDIO_SAMPLE_RATE = 48000;
const AUDIO_CHANNELS = 2;
const AUDIO_FRAME_MS = 20;
const AUDIO_FRAME_SAMPLES = (AUDIO_SAMPLE_RATE / 1000) * AUDIO_FRAME_MS * AUDIO_CHANNELS; // 1920 Int16 samples = 3840 bytes
const PREBUFFER_SAMPLES = AUDIO_FRAME_SAMPLES * 3; // 60ms per-speaker jitter pre-buffer
const MAX_SPEAKER_BUFFER_SAMPLES = AUDIO_FRAME_SAMPLES * 20; // 400ms cap per speaker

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
		this.audioListeners = new Set();
		this.audioConsumerCount = 0;
		this.audioMix = {
			audioEnabled: true,
			audioMasterVolume: 1,
			audioPerCaster: {},
			excludedUserIds: []
		};
		this.activeAudioStreams = new Map();
		this.resubscribeTimers = new Map();
		this.audioStats = {
			packetsDecoded: 0,
			decodeErrors: 0,
			streamErrors: 0,
			framesEmitted: 0,
			lastError: null
		};
		this.mixTimer = null;
		this.nextMixAtMs = 0;
		this.silentTicks = 0;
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

	subscribeAudio(fn) {
		this.audioListeners.add(fn);
		return () => {
			this.audioListeners.delete(fn);
		};
	}

	setAudioConsumerCount(count) {
		const prev = this.audioConsumerCount;
		this.audioConsumerCount = Math.max(0, Number(count) || 0);
		if (this.audioConsumerCount === 0) {
			this.stopAllAudioStreams();
		} else if (prev === 0 && this.audioMix.audioEnabled && this.connection) {
			this.syncAllMemberAudioSubscriptions();
		}
	}

	getAudioStats() {
		return {
			consumers: this.audioConsumerCount,
			activeStreams: this.activeAudioStreams.size,
			...this.audioStats
		};
	}

	updateAudioMix(castersSettings) {
		if (!castersSettings || typeof castersSettings !== 'object') return;
		const nextEnabled =
			castersSettings.audioEnabled !== undefined ? Boolean(castersSettings.audioEnabled) : true;
		const nextMaster =
			typeof castersSettings.audioMasterVolume === 'number'
				? Math.max(0, Math.min(2, castersSettings.audioMasterVolume))
				: 1;
		const nextPer =
			castersSettings.audioPerCaster && typeof castersSettings.audioPerCaster === 'object'
				? castersSettings.audioPerCaster
				: {};
		const nextExcluded = Array.isArray(castersSettings.excludedUserIds)
			? castersSettings.excludedUserIds.map((id) => String(id))
			: [];

		const wasEnabled = this.audioMix.audioEnabled;
		this.audioMix = {
			audioEnabled: nextEnabled,
			audioMasterVolume: nextMaster,
			audioPerCaster: nextPer,
			excludedUserIds: nextExcluded
		};

		if (!nextEnabled) {
			this.stopAllAudioStreams();
		} else if (this.audioConsumerCount > 0 && this.connection) {
			this.syncAllMemberAudioSubscriptions();
		} else if (wasEnabled) {
			this.syncAllMemberAudioSubscriptions();
		}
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
		this.stopAllAudioStreams();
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
		this.stopAllAudioStreams();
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
		this.syncAllMemberAudioSubscriptions();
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
		this.syncAllMemberAudioSubscriptions();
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
			this.ensureUserAudioSubscription(userId);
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

	stopAllAudioStreams() {
		if (this.mixTimer) {
			clearTimeout(this.mixTimer);
			this.mixTimer = null;
		}
		for (const t of this.resubscribeTimers.values()) {
			clearTimeout(t);
		}
		this.resubscribeTimers.clear();
		this.nextMixAtMs = 0;
		this.silentTicks = 0;
		for (const [, entry] of this.activeAudioStreams) {
			entry.closed = true;
			try {
				entry.stream.destroy();
			} catch {
				// Ignore
			}
			if (!entry.decoderDeleted) {
				entry.decoderDeleted = true;
				try {
					entry.decoder.delete();
				} catch {
					// Ignore
				}
			}
		}
		this.activeAudioStreams.clear();
	}

	syncAllMemberAudioSubscriptions() {
		if (
			!this.connection ||
			!this.audioMix.audioEnabled ||
			this.audioConsumerCount <= 0 ||
			this.audioListeners.size === 0
		) {
			return;
		}

		const excluded = new Set(this.audioMix.excludedUserIds);
		const validIds = new Set();
		for (const m of this.live.members ?? []) {
			if (!excluded.has(m.id)) {
				validIds.add(m.id);
				this.ensureUserAudioSubscription(m.id);
			}
		}

		for (const [userId, entry] of this.activeAudioStreams) {
			if (!validIds.has(userId)) {
				entry.closed = true;
				this.activeAudioStreams.delete(userId);
				try {
					entry.stream.destroy();
				} catch {
					// Ignore
				}
				if (!entry.decoderDeleted) {
					entry.decoderDeleted = true;
					try {
						entry.decoder.delete();
					} catch {
						// Ignore
					}
				}
			}
		}
	}

	ensureUserAudioSubscription(userId) {
		if (
			!this.connection ||
			!this.audioMix.audioEnabled ||
			this.audioConsumerCount <= 0 ||
			this.audioListeners.size === 0
		) {
			return;
		}
		if (!userId || userId === this.client?.user?.id) return;
		if (this.audioMix.excludedUserIds.includes(userId)) return;
		if (this.activeAudioStreams.has(userId)) return;

		const pendingResub = this.resubscribeTimers.get(userId);
		if (pendingResub) {
			clearTimeout(pendingResub);
			this.resubscribeTimers.delete(userId);
		}

		let stream;
		let decoder;
		try {
			stream = this.connection.receiver.subscribe(userId, {
				end: {
					behavior: EndBehaviorType.Manual
				}
			});
			decoder = new OpusScript(AUDIO_SAMPLE_RATE, AUDIO_CHANNELS, OpusScript.Application.AUDIO);
		} catch {
			return;
		}

		const entry = {
			stream,
			decoder,
			decoderDeleted: false,
			closed: false,
			queue: [],
			bufferedSamples: 0,
			primed: false,
			lastPacketAtMs: 0,
			emptyTicks: 0,
			lastL: 0,
			lastR: 0
		};
		this.activeAudioStreams.set(userId, entry);

		const cleanup = (err) => {
			if (entry.closed) return;
			entry.closed = true;
			if (this.activeAudioStreams.get(userId) === entry) {
				this.activeAudioStreams.delete(userId);
			}
			if (!entry.decoderDeleted) {
				entry.decoderDeleted = true;
				try {
					entry.decoder.delete();
				} catch {
					// Ignore
				}
			}
			if (err) {
				this.audioStats.streamErrors += 1;
				this.audioStats.lastError = err instanceof Error ? err.message : String(err);
				if (this.audioStats.streamErrors <= 5) {
					console.warn(`[BSSC Discord Audio] stream error for ${userId}:`, this.audioStats.lastError);
				}
				const stillInVc = (this.live.members ?? []).some((m) => m.id === userId);
				if (
					stillInVc &&
					this.connection &&
					this.audioMix.audioEnabled &&
					this.audioConsumerCount > 0 &&
					!this.audioMix.excludedUserIds.includes(userId)
				) {
					const t = setTimeout(() => {
						this.resubscribeTimers.delete(userId);
						this.ensureUserAudioSubscription(userId);
					}, 150);
					this.resubscribeTimers.set(userId, t);
				}
			}
		};

		stream.on('data', (opusPacket) => {
			if (entry.closed || !this.audioMix.audioEnabled || this.audioConsumerCount <= 0) return;
			try {
				const decoded = entry.decoder.decode(opusPacket);
				if (!decoded || decoded.byteLength < 4) return;
				const sampleCount = decoded.byteLength >> 1;
				const aligned = new Int16Array(sampleCount);
				new Uint8Array(aligned.buffer).set(decoded.subarray(0, sampleCount * 2));
				entry.queue.push(aligned);
				entry.bufferedSamples += sampleCount;
				entry.lastPacketAtMs = performance.now();
				entry.emptyTicks = 0;
				this.audioStats.packetsDecoded += 1;
				while (entry.bufferedSamples > MAX_SPEAKER_BUFFER_SAMPLES && entry.queue.length > 1) {
					const dropped = entry.queue.shift();
					if (dropped) entry.bufferedSamples -= dropped.length;
				}
				this.startMixLoop();
			} catch (err) {
				this.audioStats.decodeErrors += 1;
				this.audioStats.lastError = err instanceof Error ? err.message : String(err);
				if (this.audioStats.decodeErrors <= 5) {
					console.warn(`[BSSC Discord Audio] decode error for ${userId}:`, this.audioStats.lastError);
				}
			}
		});

		stream.once('end', () => cleanup(null));
		stream.once('close', () => cleanup(null));
		stream.on('error', (err) => cleanup(err));
	}

	startMixLoop() {
		if (this.mixTimer) return;
		this.silentTicks = 0;
		this.nextMixAtMs = performance.now() + AUDIO_FRAME_MS;
		const tick = () => {
			this.mixTimer = null;
			if (!this.audioMix.audioEnabled || this.audioConsumerCount <= 0) {
				return;
			}
			const hasAudio = this.mixAndEmitFrame();
			const hasBuffered = [...this.activeAudioStreams.values()].some((e) => e.bufferedSamples > 0);
			if (hasAudio || hasBuffered) {
				this.silentTicks = hasAudio ? 0 : this.silentTicks + 1;
				if (!hasBuffered && this.silentTicks >= 10) {
					return;
				}
				const now = performance.now();
				this.nextMixAtMs += AUDIO_FRAME_MS;
				if (this.nextMixAtMs < now - AUDIO_FRAME_MS * 3) {
					this.nextMixAtMs = now + AUDIO_FRAME_MS;
				}
				const delay = Math.max(1, Math.round(this.nextMixAtMs - now));
				this.mixTimer = setTimeout(tick, delay);
			}
		};
		this.mixTimer = setTimeout(tick, AUDIO_FRAME_MS);
	}

	mixAndEmitFrame() {
		if (this.audioListeners.size === 0) return false;
		const mix = new Float32Array(AUDIO_FRAME_SAMPLES);
		let anyConsumed = false;
		const now = performance.now();
		const masterVol = this.audioMix.audioMasterVolume;
		const perMap = this.audioMix.audioPerCaster;
		const excluded = this.audioMix.excludedUserIds;

		for (const [userId, entry] of this.activeAudioStreams) {
			const mixItem = perMap[userId];
			const isMuted = Boolean(mixItem?.muted) || excluded.includes(userId);
			const userGain = isMuted
				? 0
				: (typeof mixItem?.volume === 'number' ? Math.max(0, Math.min(2, mixItem.volume)) : 1) *
					masterVol;

			if (!entry.primed) {
				const tailReady = entry.bufferedSamples > 0 && now - entry.lastPacketAtMs >= 60;
				if (entry.bufferedSamples >= PREBUFFER_SAMPLES || tailReady) {
					entry.primed = true;
				} else {
					continue;
				}
			}

			if (entry.bufferedSamples === 0) {
				entry.emptyTicks += 1;
				if (entry.emptyTicks === 1 && userGain > 0 && (entry.lastL !== 0 || entry.lastR !== 0)) {
					const fadeFrames = 64;
					for (let f = 0; f < fadeFrames; f++) {
						const k = 1 - (f + 1) / fadeFrames;
						mix[f * 2] += entry.lastL * k;
						mix[f * 2 + 1] += entry.lastR * k;
					}
					anyConsumed = true;
				}
				entry.lastL = 0;
				entry.lastR = 0;
				if (entry.emptyTicks >= 2) {
					entry.primed = false;
				}
				continue;
			}

			entry.emptyTicks = 0;
			let offset = 0;
			while (offset < AUDIO_FRAME_SAMPLES && entry.queue.length > 0) {
				const head = entry.queue[0];
				const needed = AUDIO_FRAME_SAMPLES - offset;
				if (head.length <= needed) {
					if (userGain > 0) {
						for (let i = 0; i < head.length; i++) {
							mix[offset + i] += (head[i] / 32768) * userGain;
						}
					}
					entry.queue.shift();
					entry.bufferedSamples -= head.length;
					offset += head.length;
				} else {
					if (userGain > 0) {
						for (let i = 0; i < needed; i++) {
							mix[offset + i] += (head[i] / 32768) * userGain;
						}
					}
					entry.queue[0] = head.subarray(needed);
					entry.bufferedSamples -= needed;
					offset += needed;
				}
			}
			if (userGain > 0 && offset >= 2) {
				entry.lastL = mix[offset - 2];
				entry.lastR = mix[offset - 1];
				anyConsumed = true;
			} else {
				entry.lastL = 0;
				entry.lastR = 0;
			}
		}

		if (!anyConsumed) return false;

		const out = new Int16Array(AUDIO_FRAME_SAMPLES);
		for (let i = 0; i < AUDIO_FRAME_SAMPLES; i++) {
			let x = mix[i];
			if (x > 0.85 || x < -0.85) {
				const sign = x < 0 ? -1 : 1;
				x = sign * (0.85 + 0.15 * Math.tanh((Math.abs(x) - 0.85) / 0.15));
			}
			const clamped = Math.max(-1, Math.min(1, x));
			out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
		}

		this.audioStats.framesEmitted += 1;
		const buf = Buffer.from(out.buffer);
		for (const fn of this.audioListeners) {
			try {
				fn(buf);
			} catch {
				// Ignore listener errors
			}
		}
		return true;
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
