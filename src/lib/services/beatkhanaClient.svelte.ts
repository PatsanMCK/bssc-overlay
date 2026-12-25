import { browser } from '$app/environment';
import { io, type Socket } from 'socket.io-client';
import { encode, decode } from '@msgpack/msgpack';
import { createEmptyCastersLive } from '$lib/casters';
import { sanitizeMediaUrl, validateBeatKhanaClientUrl } from '$lib/mediaUrl';
import {
	extractSide1TeamGuid,
	parseRealtimeScore,
	resolveMatchSides,
	type ResolveSidesContext
} from './beatkhanaProcessor';
import type {
	BeatKhanaRuntimeConfig,
	DiscordCastersLive,
	LivePlayerTelemetry,
	PlayerSlot
} from '$lib/types';

export interface BeatKhanaTimeoutAvailability {
	situation: string;
	allowed: boolean;
	reason?: string | null;
}

export interface BeatKhanaTimeoutActionResult {
	ok: boolean;
	syncedToBeatKhana: boolean;
	error?: string;
}

export interface BeatKhanaCallbacks {
	onOverlayData: (bkPayload: any) => void;
	onRealtimeScores: (updates: {
		p1?: LivePlayerTelemetry;
		p2?: LivePlayerTelemetry;
		p1PlatformId?: string;
		p2PlatformId?: string;
	}) => void;
	onTaMapHash?: (hash: string) => void;
	onResetTelemetry?: () => void;
	onCastersUpdate?: (live: DiscordCastersLive) => void;
}

/**
 * Native 2026 BeatKhana! Realtime Socket.IO 4 + MessagePack client.
 * Uses BeatKhana!'s official emitWithAck packets:
 *   - authenticate (Bearer <API key bk_... or OAuth access_token>)
 *   - getTournamentOverlay + tournamentOverlayUpdate:match
 *   - match:subscribe + match:update + match:realtime + match:ta
 */
export function createBeatKhanaBridge(callbacks: BeatKhanaCallbacks) {
	let wsStatus = $state<'idle' | 'connecting' | 'authenticated' | 'error'>('idle');
	let wsMessage = $state('Idle (Manual Mode)');
	let taStatus = $state<'idle' | 'connecting' | 'connected' | 'in_match' | 'error'>('idle');
	let taMessage = $state('Waiting for BeatKhana! TA bridge');

	let socket: Socket | null = null;
	let handshakeGen = 0;
	let currentSwapSides = false;
	let lastRevision = -1;
	let lastTaMapHash: string | null = null;
	let p1Guids = new Set<string>();
	let p2Guids = new Set<string>();
	let p1TeamGuid: string | null = null;
	let p2TeamGuid: string | null = null;
	let p1PlatformIds = new Set<string>();
	let p2PlatformIds = new Set<string>();
	let currentTournamentGuid: string | null = null;
	let subscribedMatchGuid: string | null = null;
	let subscribedCastersMatchGuid: string | null = null;
	let publishedBkCasters = false;
	let timeoutAvailability = $state<BeatKhanaTimeoutAvailability | null>(null);

	const MSGPACK_DECODE_OPTIONS = {
		maxStrLength: 256 * 1024,
		maxBinLength: 512 * 1024,
		maxArrayLength: 4096,
		maxMapLength: 4096,
		maxExtLength: 65536
	} as const;

	function mapBkCastersState(bkState: any): DiscordCastersLive {
		const channelId = bkState?.channelId ? String(bkState.channelId) : null;
		const connected = Boolean(bkState?.connected);
		const rawCasters: any[] = Array.isArray(bkState?.casters) ? bkState.casters : [];
		const usedIds = new Set<string>();
		return {
			configured: Boolean(channelId || rawCasters.length > 0),
			enabled: true,
			joinVoice: connected,
			status: connected ? 'voice_connected' : channelId ? 'ready' : 'disabled',
			error: null,
			botTag: 'BeatKhana! Bot',
			guildId: null,
			guildName: null,
			channelId,
			channelName: bkState?.source === 'assigned' ? 'Assigned Casters' : 'Casters Channel',
			members: rawCasters.map((c, idx) => {
				const name = String(c?.name ?? 'Caster');
				const muted = Boolean(c?.muted);
				const baseId = String(c?.discordId || c?.key || c?.userGuid || name || `caster-${idx}`);
				const id = usedIds.has(baseId) ? `${baseId}#${idx}` : baseId;
				usedIds.add(id);
				return {
					id,
					username: '',
					displayName: name,
					avatarUrl: sanitizeMediaUrl(c?.avatarUrl, '/saba-mark-white.png', {
						allowRasterDataUri: true
					}),
					selfMute: muted,
					selfDeaf: false,
					serverMute: false,
					serverDeaf: false,
					speaking: Boolean(c?.speaking),
					inChannel: c?.inChannel !== false
				};
			}),
			updatedAtMs: Date.now()
		};
	}

	async function subscribeCasters(matchGuid: string | null | undefined, gen = handshakeGen) {
		const target = matchGuid ? String(matchGuid) : null;
		if (!socket || !target) return;
		if (subscribedCastersMatchGuid && subscribedCastersMatchGuid !== target) {
			try {
				socket.emit('casters:unsubscribe', encode({ matchGuid: subscribedCastersMatchGuid }));
			} catch {
				// Ignore
			}
			subscribedCastersMatchGuid = null;
		}
		if (subscribedCastersMatchGuid === target) return;
		subscribedCastersMatchGuid = target;
		try {
			const ack = await sendAck('casters:subscribe', { matchGuid: target });
			if (gen !== handshakeGen || !socket || subscribedCastersMatchGuid !== target) return;
			if (ack?.type === 'success' && ack.state) {
				publishedBkCasters = true;
				callbacks.onCastersUpdate?.(mapBkCastersState(ack.state));
			} else if (ack?.type === 'fail' || !ack) {
				subscribedCastersMatchGuid = null;
			}
		} catch {
			if (subscribedCastersMatchGuid === target) subscribedCastersMatchGuid = null;
		}
	}

	function decodeEvent(bytes: any): any {
		if (!bytes) return null;
		if (bytes instanceof Uint8Array || bytes instanceof ArrayBuffer) {
			try {
				return decode(
					bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes,
					MSGPACK_DECODE_OPTIONS
				);
			} catch {
				return null;
			}
		}
		return bytes;
	}

	function extractTeamGuidsFromMatch(
		match: any,
		side1Override?: string | null,
		operations?: any,
		taState?: any
	) {
		const ctx: ResolveSidesContext = {
			activePlayerGuids: Array.isArray(operations?.activePlayerGuids)
				? operations.activePlayerGuids
				: undefined,
			playerPlatformIds: operations?.playerPlatformIds ?? null,
			taPlayers: Array.isArray(taState?.players) ? taState.players : null
		};
		const resolved = resolveMatchSides(match, side1Override, ctx);
		const { side1, side2 } = resolved;
		const left = currentSwapSides ? side2 : side1;
		const right = currentSwapSides ? side1 : side2;
		const nextMatchGuid = match?.guid ? String(match.guid) : null;
		const sameTeamGuids =
			nextMatchGuid === lastGuidsMatchGuid &&
			(left?.teamGuid ?? null) === p1TeamGuid &&
			(right?.teamGuid ?? null) === p2TeamGuid;
		lastGuidsMatchGuid = nextMatchGuid;
		p1Guids = new Set(left?.userGuids ?? []);
		p2Guids = new Set(right?.userGuids ?? []);
		p1TeamGuid = left?.teamGuid ?? null;
		p2TeamGuid = right?.teamGuid ?? null;
		if (sameTeamGuids) {
			for (const pid of left?.platformIds ?? []) p1PlatformIds.add(pid);
			for (const pid of right?.platformIds ?? []) p2PlatformIds.add(pid);
		} else {
			p1PlatformIds = new Set(left?.platformIds ?? []);
			p2PlatformIds = new Set(right?.platformIds ?? []);
		}
		return resolved;
	}

	let lastGuidsMatchGuid: string | null = null;

	function setSwapSides(swap: boolean) {
		const next = Boolean(swap);
		if (next === currentSwapSides) return;
		currentSwapSides = next;
		[p1Guids, p2Guids] = [p2Guids, p1Guids];
		[p1TeamGuid, p2TeamGuid] = [p2TeamGuid, p1TeamGuid];
		[p1PlatformIds, p2PlatformIds] = [p2PlatformIds, p1PlatformIds];
	}

	function mergeLivePlatformIds(pairs: Iterable<[string, unknown]>): {
		p1Discovered?: string;
		p2Discovered?: string;
	} {
		let p1Discovered: string | undefined;
		let p2Discovered: string | undefined;
		for (const [guid, rawPid] of pairs) {
			const pid = rawPid != null ? String(rawPid).trim() : '';
			if (!guid || !/^\d+$/.test(pid)) continue;
			if (p1Guids.has(guid)) {
				if (!p1PlatformIds.has(pid)) {
					p1PlatformIds.add(pid);
					p1Discovered = pid;
				}
			} else if (p2Guids.has(guid)) {
				if (!p2PlatformIds.has(pid)) {
					p2PlatformIds.add(pid);
					p2Discovered = pid;
				}
			}
		}
		return { p1Discovered, p2Discovered };
	}

	function syncLivePlatformIdsFromTaPlayers(taPlayers: unknown) {
		if (!Array.isArray(taPlayers)) return;
		const pairs: Array<[string, unknown]> = [];
		for (const entry of taPlayers) {
			const guid = String(entry?.userGuid ?? entry?.guid ?? '');
			if (guid) pairs.push([guid, entry?.platformId]);
		}
		const { p1Discovered, p2Discovered } = mergeLivePlatformIds(pairs);
		if (p1Discovered || p2Discovered) {
			callbacks.onRealtimeScores({
				p1PlatformId: p1Discovered,
				p2PlatformId: p2Discovered
			});
		}
	}

	function applyTaState(taState: any) {
		if (!taState) {
			taStatus = 'idle';
			taMessage = 'No TournamentAssistant room linked';
			return;
		}
		if (taState.lastError) {
			taStatus = 'error';
			taMessage = `TA error: ${taState.lastError}`;
		} else if (taState.playing) {
			taStatus = 'in_match';
			const mapName =
				taState.selectedMap?.name || taState.selectedMap?.details?.name || 'Active Map';
			taMessage = `Live Playing: ${mapName}`;
		} else if (taState.roomOpen) {
			taStatus = 'in_match';
			const playerCount = Array.isArray(taState.players)
				? taState.players.filter((p: any) => p?.inRoom || p?.connected).length
				: 0;
			taMessage = `TA Room Open (${playerCount} player${playerCount === 1 ? '' : 's'} connected)`;
		} else if (taState.joined || taState.connection === 'connected') {
			taStatus = 'connected';
			taMessage = 'BeatKhana! TA bridge connected — room closed';
		} else {
			taStatus = 'connecting';
			taMessage = `TA bridge: ${taState.connection || 'waiting'}`;
		}

		syncLivePlatformIdsFromTaPlayers(taState.players);

		const levelId =
			taState.selectedMap?.hash ||
			taState.selectedMap?.levelId ||
			taState.selectedMap?.gameplayParameters?.beatmap?.levelId;
		if (levelId) {
			const clean = String(levelId).toUpperCase().replace(/^CUSTOM_LEVEL_/i, '');
			if (/^[0-9A-F]{40}$/.test(clean)) {
				if (lastTaMapHash !== null && lastTaMapHash !== clean) {
					callbacks.onResetTelemetry?.();
				}
				lastTaMapHash = clean;
				callbacks.onTaMapHash?.(clean);
			}
		}
	}

	function applyDetail(detail: any, notice?: any) {
		if (!detail) return;
		if (
			subscribedMatchGuid &&
			detail.matchGuid &&
			String(detail.matchGuid) !== subscribedMatchGuid
		) {
			return; // Ignore updates for a previously subscribed match
		}
		if (typeof detail.revision === 'number' && Number.isFinite(detail.revision)) {
			if (detail.revision < lastRevision) {
				return; // Drop stale out-of-order revision
			}
			lastRevision = detail.revision;
		}
		if (detail.tournamentGuid) {
			currentTournamentGuid = String(detail.tournamentGuid);
		}
		if (detail.operations?.timeoutAvailability !== undefined) {
			timeoutAvailability = detail.operations.timeoutAvailability ?? null;
		}
		if (detail.match) {
			const side1Override = extractSide1TeamGuid(detail.match, detail.operations);
			const resolved = extractTeamGuidsFromMatch(
				detail.match,
				side1Override,
				detail.operations,
				detail.tournamentAssistant
			);
			callbacks.onOverlayData({
				match: detail.match,
				detail,
				notice: notice ?? detail.notice ?? null,
				_preResolved: { side1Override, resolved }
			});
		}
		// Only apply TA state when detail came from staff/overlay room or carries non-null TA state
		if (
			detail.tournamentAssistant !== undefined &&
			(detail.isPrivate !== false || detail.tournamentAssistant !== null)
		) {
			applyTaState(detail.tournamentAssistant);
		}
	}

	function applyOverlaySnapshot(overlayObj: any) {
		if (!overlayObj) return;
		if (overlayObj.tournamentGuid || overlayObj.match?.tournamentGuid) {
			currentTournamentGuid = String(
				overlayObj.tournamentGuid ?? overlayObj.match?.tournamentGuid
			);
		}
		if (overlayObj.matchOperationsState?.timeoutAvailability !== undefined) {
			timeoutAvailability = overlayObj.matchOperationsState.timeoutAvailability ?? null;
		}
		if (overlayObj.match) {
			const side1Override = extractSide1TeamGuid(overlayObj.match, overlayObj.matchOperationsState);
			const resolved = extractTeamGuidsFromMatch(
				overlayObj.match,
				side1Override,
				overlayObj.matchOperationsState,
				overlayObj.tournamentAssistant
			);
			callbacks.onOverlayData({ ...overlayObj, _preResolved: { side1Override, resolved } });
		} else {
			callbacks.onOverlayData(overlayObj);
		}
		if (overlayObj.tournamentAssistant !== undefined) {
			applyTaState(overlayObj.tournamentAssistant);
		}
	}

	function unsubscribeCurrentMatch() {
		if (socket && subscribedMatchGuid) {
			try {
				socket.emit('match:unsubscribe', encode({ matchGuid: subscribedMatchGuid }));
			} catch {
				// Ignore
			}
		}
		if (socket && subscribedCastersMatchGuid) {
			try {
				socket.emit('casters:unsubscribe', encode({ matchGuid: subscribedCastersMatchGuid }));
			} catch {
				// Ignore
			}
		}
		subscribedMatchGuid = null;
		subscribedCastersMatchGuid = null;
	}

	function closeErroredSocket() {
		if (!socket) return;
		const old = socket;
		socket = null;
		old.removeAllListeners();
		old.disconnect();
	}

	function disconnect() {
		handshakeGen += 1;
		if (socket) {
			unsubscribeCurrentMatch();
			socket.removeAllListeners();
			socket.disconnect();
			socket = null;
		}
		subscribedMatchGuid = null;
		subscribedCastersMatchGuid = null;
		currentTournamentGuid = null;
		currentSwapSides = false;
		lastGuidsMatchGuid = null;
		lastRevision = -1;
		lastTaMapHash = null;
		p1Guids.clear();
		p2Guids.clear();
		p1TeamGuid = null;
		p2TeamGuid = null;
		p1PlatformIds.clear();
		p2PlatformIds.clear();
		timeoutAvailability = null;
		wsStatus = 'idle';
		wsMessage = 'Disconnected';
		taStatus = 'idle';
		taMessage = 'Waiting for BeatKhana! TA bridge';
		if (publishedBkCasters) {
			publishedBkCasters = false;
			callbacks.onCastersUpdate?.(createEmptyCastersLive());
		}
	}

	async function sendAck(event: string, payload: Record<string, unknown> = {}): Promise<any> {
		if (!socket) throw new Error('Socket not connected');
		const raw = await socket.timeout(15_000).emitWithAck(event, encode(payload));
		return decodeEvent(raw);
	}

	function connect(cfg: BeatKhanaRuntimeConfig) {
		if (!browser) return;
		disconnect();
		currentSwapSides = Boolean(cfg.swapSides);
		currentTournamentGuid = cfg.tournamentGuid ? String(cfg.tournamentGuid) : null;

		if (!cfg.enabled) {
			wsStatus = 'idle';
			wsMessage = 'Idle (Manual Mode)';
			return;
		}

		const hasOverlayTarget = Boolean(cfg.tournamentGuid && cfg.overlayGuid);
		const hasMatchTarget = Boolean(cfg.matchGuid);

		if (!hasOverlayTarget && !hasMatchTarget) {
			wsStatus = 'error';
			wsMessage = 'Enter Tournament GUID + Overlay GUID (or a direct Match GUID)';
			return;
		}

		wsStatus = 'connecting';
		wsMessage = 'Connecting to BeatKhana! Socket.IO...';

		const rawUrl = (cfg.wsUrl || 'wss://wss.beatkhana.com').trim();
		const wsUrlCheck = validateBeatKhanaClientUrl(rawUrl, 'ws');
		if (!wsUrlCheck.ok) {
			wsStatus = 'error';
			wsMessage = wsUrlCheck.error;
			return;
		}
		const url = wsUrlCheck.url;
		socket = io(url, { transports: ['websocket'] });

		const runHandshake = async (gen: number) => {
			try {
				let authedUser = '';
				if (cfg.authToken) {
					wsMessage = 'Authenticating with BeatKhana!...';
					const authAck = await sendAck('authenticate', {
						token: cfg.authToken.startsWith('Bearer ')
							? cfg.authToken
							: `Bearer ${cfg.authToken}`
					});
					if (gen !== handshakeGen || !socket) return;
					if (!authAck?.success) {
						wsStatus = 'error';
						wsMessage = `Auth failed: ${authAck?.error || 'Invalid token or API key'}`;
						closeErroredSocket();
						return;
					}
					authedUser = authAck.userData?.username ? ` (${authAck.userData.username})` : '';
				} else if (hasOverlayTarget) {
					wsStatus = 'error';
					wsMessage = 'Overlay mode requires a BeatKhana! API Key or OAuth token';
					closeErroredSocket();
					return;
				}

				if (hasOverlayTarget) {
					wsMessage = `Authenticated${authedUser} — loading overlay...`;
					const ovAck = await sendAck('getTournamentOverlay', {
						tournamentGuid: cfg.tournamentGuid,
						overlayGuid: cfg.overlayGuid
					});
					if (gen !== handshakeGen || !socket) return;
					if (ovAck?.type === 'fail') {
						wsStatus = 'error';
						wsMessage = `Overlay load failed: ${ovAck.error || 'Check Tournament/Overlay GUID'}`;
						closeErroredSocket();
						return;
					}
					wsStatus = 'authenticated';
					wsMessage = ovAck?.overlay?.match
						? `Live Overlay Synced${authedUser}`
						: `Connected${authedUser} — waiting for match assignment`;
					applyOverlaySnapshot(ovAck?.overlay);

					// Also follow the assigned match via match:subscribe (with overlayGuid for full overlay access)
					const assignedMatchGuid = ovAck?.overlay?.match?.guid;
					if (assignedMatchGuid) {
						const targetGuid = String(assignedMatchGuid);
						subscribedMatchGuid = targetGuid;
						const mAck = await sendAck('match:subscribe', {
							matchGuid: targetGuid,
							overlayGuid: cfg.overlayGuid
						});
						if (gen !== handshakeGen || !socket || subscribedMatchGuid !== targetGuid) return;
						if (mAck?.type === 'fail') {
							subscribedMatchGuid = null;
							return;
						}
						if (mAck?.type === 'success' && mAck.detail) {
							applyDetail(mAck.detail);
						}
						await subscribeCasters(targetGuid, gen);
					}
				} else if (hasMatchTarget) {
					wsMessage = `Subscribing to match${authedUser}...`;
					const subPayload: Record<string, unknown> = { matchGuid: cfg.matchGuid };
					if (cfg.overlayGuid) subPayload.overlayGuid = cfg.overlayGuid;
					subscribedMatchGuid = cfg.matchGuid;
					const mAck = await sendAck('match:subscribe', subPayload);
					if (gen !== handshakeGen || !socket) return;
					if (mAck?.type === 'fail') {
						subscribedMatchGuid = null;
						wsStatus = 'error';
						wsMessage = `Match subscribe failed: ${mAck.error || 'Check Match GUID'}`;
						closeErroredSocket();
						return;
					}
					wsStatus = 'authenticated';
					wsMessage = cfg.authToken
						? `Live Match Synced${authedUser}`
						: 'Live Match Synced (Public View — add API Key for TA live scores)';
					if (mAck?.detail) {
						applyDetail(mAck.detail);
					}
					await subscribeCasters(cfg.matchGuid, gen);
				}
			} catch (err) {
				if (gen !== handshakeGen) return;
				subscribedMatchGuid = null;
				subscribedCastersMatchGuid = null;
				wsStatus = 'error';
				wsMessage = err instanceof Error ? `BeatKhana! error: ${err.message}` : 'Handshake failed';
				closeErroredSocket();
			}
		};

		socket.on('connect', () => {
			lastRevision = -1;
			subscribedMatchGuid = null;
			subscribedCastersMatchGuid = null;
			const gen = ++handshakeGen;
			runHandshake(gen);
		});

		socket.on('connect_error', (err) => {
			wsStatus = 'error';
			wsMessage = `WebSocket error: ${err.message}`;
		});

		socket.on('disconnect', () => {
			subscribedMatchGuid = null;
			subscribedCastersMatchGuid = null;
			if (wsStatus === 'authenticated') {
				wsStatus = 'connecting';
				wsMessage = 'Reconnecting to BeatKhana!...';
			}
		});

		socket.on('authentication:expired', (raw: any) => {
			const data = decodeEvent(raw);
			wsStatus = 'error';
			wsMessage = `Session expired: ${data?.reason || 'Refresh token or check API key'}`;
			socket?.disconnect();
		});

		// Overlay switched to a new match
		socket.on('tournamentOverlayUpdate:match', async (raw: any) => {
			const gen = handshakeGen;
			const data = decodeEvent(raw);
			const nextOverlay = data?.newOverlay ?? data?.overlay;
			if (!nextOverlay) return;
			lastRevision = -1;
			lastTaMapHash = null;
			callbacks.onResetTelemetry?.();
			const nextMatchGuid = nextOverlay?.match?.guid ? String(nextOverlay.match.guid) : null;
			if (subscribedMatchGuid && subscribedMatchGuid !== nextMatchGuid) {
				unsubscribeCurrentMatch();
			}
			if (!nextMatchGuid) {
				lastGuidsMatchGuid = null;
				p1Guids.clear();
				p2Guids.clear();
				p1TeamGuid = null;
				p2TeamGuid = null;
				p1PlatformIds.clear();
				p2PlatformIds.clear();
				if (publishedBkCasters) {
					publishedBkCasters = false;
					callbacks.onCastersUpdate?.(createEmptyCastersLive());
				}
			}
			applyOverlaySnapshot(nextOverlay);
			if (nextMatchGuid && nextMatchGuid !== subscribedMatchGuid) {
				subscribedMatchGuid = nextMatchGuid;
				try {
					const subPayload: Record<string, unknown> = { matchGuid: nextMatchGuid };
					if (cfg.overlayGuid) subPayload.overlayGuid = cfg.overlayGuid;
					const mAck = await sendAck('match:subscribe', subPayload);
					if (gen !== handshakeGen || !socket || subscribedMatchGuid !== nextMatchGuid) return;
					if (mAck?.type === 'fail') {
						subscribedMatchGuid = null;
						return;
					}
					if (mAck?.type === 'success' && mAck.detail) applyDetail(mAck.detail);
				} catch {
					// Server already moved overlay socket to new match room
				}
				if (gen !== handshakeGen || !socket || subscribedMatchGuid !== nextMatchGuid) return;
				await subscribeCasters(nextMatchGuid, gen);
			}
		});

		// Live BeatKhana! Discord casters & speaking updates
		socket.on('casters:update', (raw: any) => {
			const data = decodeEvent(raw);
			const st = data?.state ?? data;
			if (!st) return;
			if (
				subscribedCastersMatchGuid &&
				st.matchGuid &&
				String(st.matchGuid) !== subscribedCastersMatchGuid
			) {
				return;
			}
			publishedBkCasters = true;
			callbacks.onCastersUpdate?.(mapBkCastersState(st));
		});

		// Modern 2026 match live updates (players, scores, picks/bans, results, TA state)
		socket.on('match:update', (raw: any) => {
			if (!subscribedMatchGuid) return;
			const data = decodeEvent(raw);
			if (data?.detail) {
				applyDetail(data.detail, data.notice);
			}
		});

		// Modern 2026 server-bridged realtime TournamentAssistant scores (~7fps, staff room)
		socket.on('match:realtime', (raw: any) => {
			if (!subscribedMatchGuid) return;
			const data = decodeEvent(raw);
			if (
				data?.matchGuid &&
				String(data.matchGuid) !== subscribedMatchGuid
			) {
				return;
			}
			if (data?.timeoutAvailability !== undefined) {
				timeoutAvailability = data.timeoutAvailability ?? null;
			}
			const scoresMap = data?.latestRealtimeScores;
			if (!scoresMap || typeof scoresMap !== 'object') return;

			let p1DiscoveredPid: string | undefined;
			let p2DiscoveredPid: string | undefined;
			if (data?.playerPlatformIds && typeof data.playerPlatformIds === 'object') {
				const merged = mergeLivePlatformIds(Object.entries(data.playerPlatformIds));
				p1DiscoveredPid = merged.p1Discovered;
				p2DiscoveredPid = merged.p2Discovered;
			}

			const batch: {
				p1?: LivePlayerTelemetry;
				p2?: LivePlayerTelemetry;
				p1PlatformId?: string;
				p2PlatformId?: string;
			} = {};
			if (p1DiscoveredPid) batch.p1PlatformId = p1DiscoveredPid;
			if (p2DiscoveredPid) batch.p2PlatformId = p2DiscoveredPid;

			for (const [key, scoreObj] of Object.entries(scoresMap)) {
				const isP1 = p1Guids.has(key) || p1PlatformIds.has(key);
				const isP2 = !isP1 && (p2Guids.has(key) || p2PlatformIds.has(key));
				if (!isP1 && !isP2) continue;
				const telemetry = parseRealtimeScore(scoreObj);
				if (isP1) batch.p1 = telemetry;
				else batch.p2 = telemetry;
			}
			if (batch.p1 || batch.p2 || batch.p1PlatformId || batch.p2PlatformId) {
				callbacks.onRealtimeScores(batch);
			}
		});

		// Modern 2026 server-bridged TournamentAssistant room & map state
		socket.on('match:ta', (raw: any) => {
			if (!subscribedMatchGuid) return;
			const data = decodeEvent(raw);
			if (
				data?.matchGuid &&
				String(data.matchGuid) !== subscribedMatchGuid
			) {
				return;
			}
			if (data?.state !== undefined) {
				applyTaState(data.state);
			}
		});

		// Legacy compatibility events (still emitted by older coordinators)
		const handleLegacy = (raw: any) => {
			if (!subscribedMatchGuid) return;
			const data = decodeEvent(raw);
			const nextOverlay = data?.newOverlay ?? data?.overlay;
			if (!nextOverlay) return;
			if (nextOverlay?.match?.guid && String(nextOverlay.match.guid) !== subscribedMatchGuid) {
				return;
			}
			if (lastRevision >= 0) return;
			applyOverlaySnapshot(nextOverlay);
		};
		socket.on('tournamentOverlayUpdate:matchDetails', handleLegacy);
		socket.on('picksBansOverlayUpdate:state:addAction', handleLegacy);
		socket.on('matchOverlayUpdate:scoreSubmit', handleLegacy);
		socket.on('matchOverlayUpdate:playerVolumes', handleLegacy);
	}

	async function sendTimeoutRpc(
		event: 'match:callTimeout' | 'match:endTimeout',
		payload: Record<string, unknown>,
		fallbackError: string
	): Promise<BeatKhanaTimeoutActionResult> {
		try {
			const ack = await sendAck(event, payload);
			if (ack?.type === 'success') {
				if (ack.detail) applyDetail(ack.detail, ack.notice);
				return { ok: true, syncedToBeatKhana: true };
			}
			return {
				ok: false,
				syncedToBeatKhana: false,
				error: String(ack?.error || ack?.message || fallbackError)
			};
		} catch (err) {
			return {
				ok: false,
				syncedToBeatKhana: false,
				error: err instanceof Error ? err.message : `${event} failed`
			};
		}
	}

	async function callTimeout(opts: {
		kind: 'team';
		slot?: PlayerSlot | null;
		durationSeconds?: number;
		override?: boolean;
	}): Promise<BeatKhanaTimeoutActionResult> {
		if (!socket || wsStatus !== 'authenticated' || !subscribedMatchGuid) {
			return { ok: false, syncedToBeatKhana: false, error: 'BeatKhana! socket not connected to a live match' };
		}
		const rawDur = opts.durationSeconds ?? 300;
		const safeDur = Number.isFinite(rawDur) ? Math.max(15, Math.min(3600, Math.round(rawDur))) : 300;
		const teamGuid = opts.slot === 'p1' ? p1TeamGuid : opts.slot === 'p2' ? p2TeamGuid : null;
		if (!teamGuid) {
			return { ok: false, syncedToBeatKhana: false, error: 'Team GUID not resolved on BeatKhana!' };
		}
		const payload: Record<string, unknown> = {
			matchGuid: subscribedMatchGuid,
			kind: opts.kind,
			durationSeconds: safeDur,
			override: opts.override !== false,
			teamGuid
		};
		if (currentTournamentGuid) payload.tournamentGuid = currentTournamentGuid;
		return sendTimeoutRpc('match:callTimeout', payload, 'BeatKhana! refused timeout');
	}

	async function endTimeout(): Promise<BeatKhanaTimeoutActionResult> {
		if (!socket || wsStatus !== 'authenticated' || !subscribedMatchGuid) {
			return { ok: false, syncedToBeatKhana: false, error: 'BeatKhana! socket not connected to a live match' };
		}
		const payload: Record<string, unknown> = { matchGuid: subscribedMatchGuid };
		if (currentTournamentGuid) payload.tournamentGuid = currentTournamentGuid;
		return sendTimeoutRpc('match:endTimeout', payload, 'BeatKhana! refused endTimeout');
	}

	return {
		get wsStatus() {
			return wsStatus;
		},
		get wsMessage() {
			return wsMessage;
		},
		get taStatus() {
			return taStatus;
		},
		get taMessage() {
			return taMessage;
		},
		get timeoutAvailability() {
			return timeoutAvailability;
		},
		get hasLiveMatch() {
			return wsStatus === 'authenticated' && Boolean(subscribedMatchGuid);
		},
		connect,
		disconnect,
		setSwapSides,
		callTimeout,
		endTimeout
	};
}
