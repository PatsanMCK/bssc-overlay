import { browser } from '$app/environment';
import { io, type Socket } from 'socket.io-client';
import { encode, decode } from '@msgpack/msgpack';
import { resolveMatchSides } from './beatkhanaProcessor';
import type { BeatKhanaRuntimeConfig, LivePlayerTelemetry } from '$lib/types';

export interface BeatKhanaCallbacks {
	onOverlayData: (bkPayload: any) => void;
	onRealtimeScores: (updates: { p1?: LivePlayerTelemetry; p2?: LivePlayerTelemetry }) => void;
	onTaMapHash?: (hash: string) => void;
}

function optionalFinite(raw: unknown): number | undefined {
	if (raw === null || raw === undefined || raw === '') return undefined;
	const n = Number(raw);
	return Number.isFinite(n) ? n : undefined;
}

function parseRealtimeScore(raw: any): LivePlayerTelemetry {
	const accRaw = Number(raw?.accuracy ?? 0);
	const tel: LivePlayerTelemetry = {
		accuracy: accRaw > 0 && accRaw <= 1 ? accRaw * 100 : accRaw,
		score: Math.floor(Number(raw?.score ?? raw?.modifiedScore ?? raw?.scoreWithModifiers ?? 0)),
		combo: Number(raw?.combo ?? 0),
		notesMissed: Number(raw?.notesMissed ?? raw?.misses ?? 0),
		badCuts: Number(raw?.badCuts ?? 0),
		wallHits: Number(raw?.wallHits ?? 0),
		bombHits: Number(raw?.bombHits ?? 0)
	};

	const songPosition = optionalFinite(raw?.songPosition);
	const scoreWithModifiers = optionalFinite(raw?.scoreWithModifiers ?? raw?.modifiedScore);
	const maxScore = optionalFinite(raw?.maxScore);
	const maxScoreWithModifiers = optionalFinite(raw?.maxScoreWithModifiers);
	const maxCombo = optionalFinite(raw?.maxCombo);
	const playerHealth = optionalFinite(raw?.playerHealth ?? raw?.health);

	if (songPosition !== undefined) tel.songPosition = songPosition;
	if (scoreWithModifiers !== undefined) tel.scoreWithModifiers = Math.floor(scoreWithModifiers);
	if (maxScore !== undefined) tel.maxScore = Math.floor(maxScore);
	if (maxScoreWithModifiers !== undefined)
		tel.maxScoreWithModifiers = Math.floor(maxScoreWithModifiers);
	if (maxCombo !== undefined) tel.maxCombo = Math.floor(maxCombo);
	if (playerHealth !== undefined) tel.playerHealth = playerHealth;

	return tel;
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
	let lastRevision = -1;
	let p1Guids: string[] = [];
	let p2Guids: string[] = [];
	let p1PlatformIds: string[] = [];
	let p2PlatformIds: string[] = [];
	let subscribedMatchGuid: string | null = null;

	function decodeEvent(bytes: any): any {
		if (!bytes) return null;
		if (bytes instanceof Uint8Array || bytes instanceof ArrayBuffer) {
			return decode(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes);
		}
		return bytes;
	}

	function extractTeamGuidsFromMatch(match: any) {
		const { side1, side2 } = resolveMatchSides(match);
		p1Guids = side1?.userGuids ?? [];
		p2Guids = side2?.userGuids ?? [];
		p1PlatformIds = side1?.platformIds ?? [];
		p2PlatformIds = side2?.platformIds ?? [];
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
			const mapName = taState.selectedMap?.name || taState.selectedMap?.details?.name || 'Active Map';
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

		const levelId =
			taState.selectedMap?.hash ||
			taState.selectedMap?.levelId ||
			taState.selectedMap?.gameplayParameters?.beatmap?.levelId;
		if (levelId && callbacks.onTaMapHash) {
			const clean = String(levelId).toUpperCase().replace(/^CUSTOM_LEVEL_/, '');
			if (clean.length === 40) callbacks.onTaMapHash(clean);
		}
	}

	function applyDetail(detail: any) {
		if (!detail) return;
		if (typeof detail.revision === 'number' && detail.revision < lastRevision) {
			return; // Drop stale out-of-order revision
		}
		if (typeof detail.revision === 'number') {
			lastRevision = detail.revision;
		}
		if (detail.match) {
			extractTeamGuidsFromMatch(detail.match);
			callbacks.onOverlayData({ match: detail.match, detail });
		}
		if (detail.tournamentAssistant !== undefined) {
			applyTaState(detail.tournamentAssistant);
		}
	}

	function applyOverlaySnapshot(overlayObj: any) {
		if (!overlayObj) return;
		if (overlayObj.match) {
			extractTeamGuidsFromMatch(overlayObj.match);
		}
		callbacks.onOverlayData(overlayObj);
		if (overlayObj.tournamentAssistant !== undefined) {
			applyTaState(overlayObj.tournamentAssistant);
		}
	}

	function disconnect() {
		if (socket) {
			if (subscribedMatchGuid) {
				try {
					socket.emit('match:unsubscribe', encode({ matchGuid: subscribedMatchGuid }));
				} catch {
					// Ignore
				}
			}
			socket.removeAllListeners();
			socket.disconnect();
			socket = null;
		}
		subscribedMatchGuid = null;
		lastRevision = -1;
		p1Guids = [];
		p2Guids = [];
		p1PlatformIds = [];
		p2PlatformIds = [];
		wsStatus = 'idle';
		wsMessage = 'Disconnected';
		taStatus = 'idle';
		taMessage = 'Waiting for BeatKhana! TA bridge';
	}

	async function sendAck(event: string, payload: Record<string, unknown> = {}): Promise<any> {
		if (!socket) throw new Error('Socket not connected');
		const raw = await socket.timeout(15_000).emitWithAck(event, encode(payload));
		return decodeEvent(raw);
	}

	function connect(cfg: BeatKhanaRuntimeConfig) {
		if (!browser) return;
		disconnect();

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

		const url = (cfg.wsUrl || 'wss://wss.beatkhana.com').replace(/\/$/, '');
		socket = io(url, { transports: ['websocket'] });

		const runHandshake = async () => {
			try {
				let authedUser = '';
				if (cfg.authToken) {
					wsMessage = 'Authenticating with BeatKhana!...';
					const authAck = await sendAck('authenticate', {
						token: cfg.authToken.startsWith('Bearer ')
							? cfg.authToken
							: `Bearer ${cfg.authToken}`
					});
					if (!authAck?.success) {
						wsStatus = 'error';
						wsMessage = `Auth failed: ${authAck?.error || 'Invalid token or API key'}`;
						socket?.disconnect();
						return;
					}
					authedUser = authAck.userData?.username ? ` (${authAck.userData.username})` : '';
				} else if (hasOverlayTarget) {
					wsStatus = 'error';
					wsMessage = 'Overlay mode requires a BeatKhana! API Key or OAuth token';
					socket?.disconnect();
					return;
				}

				if (hasOverlayTarget) {
					wsMessage = `Authenticated${authedUser} — loading overlay...`;
					const ovAck = await sendAck('getTournamentOverlay', {
						tournamentGuid: cfg.tournamentGuid,
						overlayGuid: cfg.overlayGuid
					});
					if (ovAck?.type === 'fail') {
						wsStatus = 'error';
						wsMessage = `Overlay load failed: ${ovAck.error || 'Check Tournament/Overlay GUID'}`;
						return;
					}
					wsStatus = 'authenticated';
					wsMessage = ovAck?.overlay?.match
						? `Live Overlay Synced${authedUser}`
						: `Connected${authedUser} — waiting for match assignment`;
					applyOverlaySnapshot(ovAck?.overlay);

					// Also follow the assigned match via match:subscribe so revisioned updates & realtime scores flow reliably
					const assignedMatchGuid = ovAck?.overlay?.match?.guid;
					if (assignedMatchGuid) {
						subscribedMatchGuid = String(assignedMatchGuid);
						const mAck = await sendAck('match:subscribe', { matchGuid: subscribedMatchGuid });
						if (mAck?.type === 'success' && mAck.detail) {
							applyDetail(mAck.detail);
						}
					}
				} else if (hasMatchTarget) {
					wsMessage = `Subscribing to match${authedUser}...`;
					subscribedMatchGuid = cfg.matchGuid;
					const mAck = await sendAck('match:subscribe', { matchGuid: cfg.matchGuid });
					if (mAck?.type === 'fail') {
						wsStatus = 'error';
						wsMessage = `Match subscribe failed: ${mAck.error || 'Check Match GUID'}`;
						return;
					}
					wsStatus = 'authenticated';
					wsMessage = cfg.authToken
						? `Live Match Synced${authedUser}`
						: 'Live Match Synced (Public View — add API Key for TA live scores)';
					if (mAck?.detail) {
						applyDetail(mAck.detail);
					}
				}
			} catch (err) {
				wsStatus = 'error';
				wsMessage = err instanceof Error ? `BeatKhana! error: ${err.message}` : 'Handshake failed';
			}
		};

		socket.on('connect', () => {
			lastRevision = -1;
			runHandshake();
		});

		socket.on('connect_error', (err) => {
			wsStatus = 'error';
			wsMessage = `WebSocket error: ${err.message}`;
		});

		socket.on('disconnect', () => {
			if (wsStatus === 'authenticated') {
				wsStatus = 'connecting';
				wsMessage = 'Reconnecting to BeatKhana!...';
			}
		});

		socket.on('authentication:expired', (raw: any) => {
			const data = decodeEvent(raw);
			wsStatus = 'error';
			wsMessage = `Session expired: ${data?.reason || 'Refresh token or check API key'}`;
		});

		// Overlay switched to a new match
		socket.on('tournamentOverlayUpdate:match', async (raw: any) => {
			const data = decodeEvent(raw);
			const nextOverlay = data?.newOverlay ?? data?.overlay;
			if (!nextOverlay) return;
			lastRevision = -1;
			applyOverlaySnapshot(nextOverlay);
			const nextMatchGuid = nextOverlay?.match?.guid ? String(nextOverlay.match.guid) : null;
			if (nextMatchGuid && nextMatchGuid !== subscribedMatchGuid) {
				subscribedMatchGuid = nextMatchGuid;
				try {
					const mAck = await sendAck('match:subscribe', { matchGuid: nextMatchGuid });
					if (mAck?.type === 'success' && mAck.detail) applyDetail(mAck.detail);
				} catch {
					// Server already moved overlay socket to new match room
				}
			}
		});

		// Modern 2026 match live updates (players, scores, picks/bans, results, TA state)
		socket.on('match:update', (raw: any) => {
			const data = decodeEvent(raw);
			if (data?.detail) {
				applyDetail(data.detail);
			}
		});

		// Modern 2026 server-bridged realtime TournamentAssistant scores (~7fps, staff room)
		socket.on('match:realtime', (raw: any) => {
			const data = decodeEvent(raw);
			const scoresMap = data?.latestRealtimeScores;
			if (!scoresMap || typeof scoresMap !== 'object') return;

			const batch: { p1?: LivePlayerTelemetry; p2?: LivePlayerTelemetry } = {};
			for (const [key, scoreObj] of Object.entries(scoresMap)) {
				const telemetry = parseRealtimeScore(scoreObj);
				if (p1Guids.includes(key) || p1PlatformIds.includes(key)) {
					batch.p1 = telemetry;
				} else if (p2Guids.includes(key) || p2PlatformIds.includes(key)) {
					batch.p2 = telemetry;
				}
			}
			if (batch.p1 || batch.p2) {
				callbacks.onRealtimeScores(batch);
			}
		});

		// Modern 2026 server-bridged TournamentAssistant room & map state
		socket.on('match:ta', (raw: any) => {
			const data = decodeEvent(raw);
			if (data?.state !== undefined) {
				applyTaState(data.state);
			}
		});

		// Legacy compatibility events (still emitted by older coordinators)
		const handleLegacy = (raw: any) => {
			const data = decodeEvent(raw);
			const nextOverlay = data?.newOverlay ?? data?.overlay;
			if (nextOverlay) applyOverlaySnapshot(nextOverlay);
		};
		socket.on('tournamentOverlayUpdate:matchDetails', handleLegacy);
		socket.on('picksBansOverlayUpdate:state:addAction', handleLegacy);
		socket.on('matchOverlayUpdate:scoreSubmit', handleLegacy);
		socket.on('matchOverlayUpdate:playerVolumes', handleLegacy);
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
		connect,
		disconnect
	};
}
