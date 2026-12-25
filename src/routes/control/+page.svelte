<script lang="ts">
	import { onMount } from 'svelte';
	import { browser } from '$app/environment';
	import { env } from '$env/dynamic/public';
	import './control.css';
	import { createOverlaySync } from '$lib/client/sync.svelte';
	import BeatKhanaTab from '$lib/components/control/BeatKhanaTab.svelte';
	import CastersTab from '$lib/components/control/CastersTab.svelte';
	import DraftTab from '$lib/components/control/DraftTab.svelte';
	import MapEndTab from '$lib/components/control/MapEndTab.svelte';
	import MatchTab from '$lib/components/control/MatchTab.svelte';
	import PreviewTab from '$lib/components/control/PreviewTab.svelte';
	import SpotifyTab from '$lib/components/control/SpotifyTab.svelte';
	import WaitingTab from '$lib/components/control/WaitingTab.svelte';
	import WinterCrystalIcon from '$lib/components/overlay/WinterCrystalIcon.svelte';
	import {
		buildManualTeamBreak,
		buildManualTechnicalBreak,
		clearBreakTimeout,
		extendManualBreakTimeout
	} from '$lib/control/breakActions';
	import {
		addCustomStep,
		applyCurrentFlowStep,
		moveCustomStep,
		removeCustomStep,
		resetDraftFields,
		resetDraftOnly,
		selectFlowPreset,
		setMapStatus,
		toggleProtect,
		undoLastFlowStep
	} from '$lib/control/draftActions';
	import {
		adjustScore,
		buildPlayedResult,
		buildResetOverlay,
		buildSideSelectEvent,
		clearSeriesLog,
		loadUpcomingMatchIntoWaiting,
		pushMapResult,
		removeHistoryEntry,
		resetReplays,
		selectActiveMap,
		toggleReplayAvailable
	} from '$lib/control/matchActions';
	import { cloneQualifiersMaps } from '$lib/defaultState';
	import { formatDuration } from '$lib/format';
	import { validateBeatKhanaClientUrl, validateSpotifyAuthorizeUrl } from '$lib/mediaUrl';
	import { toggleModifierList } from '$lib/modifiers';
	import { createBeatKhanaBridge } from '$lib/services/beatkhanaClient.svelte';
	import {
		DEFAULT_FALLBACK_AVATAR,
		applyBeatKhanaOverlayToState,
		emptyTelemetry,
		normalizeDiff,
		swapOverlaySides
	} from '$lib/services/beatkhanaProcessor';
	import {
		createDefaultSpotifyCornerLayouts,
		getDefaultSpotifyCornerLayout,
		resolveSpotifyCornerLayout
	} from '$lib/spotify';
	import { collectNumericIds } from '$lib/format';
	import type {
		CornerPosition,
		DraftActionType,
		LivePlayerTelemetry,
		OverlayState,
		PlayedMapResult,
		PlayerInfo,
		PlayerSlot,
		PoolMap,
		PreviewFileInfo,
		SceneId,
		TransitionStyle
	} from '$lib/types';

	type TabId = 'draft' | 'match' | 'waiting' | 'preview' | 'mapend' | 'beatkhana' | 'casters' | 'spotify';
	type PendingTelemetry = {
		p1?: LivePlayerTelemetry;
		p2?: LivePlayerTelemetry;
		p1PlatformId?: string;
		p2PlatformId?: string;
	};

	const sync = createOverlaySync('control');

	let activeTab = $state<TabId>('draft');
	let showLivePreview = $state(true);
	let copiedUrl = $state(false);
	let confirmResetAll = $state(false);
	let statusToast = $state<string | null>(null);
	let toastTimer: ReturnType<typeof setTimeout> | null = null;
	let copiedUrlTimer: ReturnType<typeof setTimeout> | null = null;
	let confirmResetTimer: ReturnType<typeof setTimeout> | null = null;
	let disposed = false;

	// Single shared coalesce timer batches rapid multi-field edits into one WS broadcast
	let patchTimer: ReturnType<typeof setTimeout> | null = null;
	const pendingPatches = new Map<string, (d: OverlayState) => void>();

	function flushPendingPatches() {
		if (patchTimer) {
			clearTimeout(patchTimer);
			patchTimer = null;
		}
		if (pendingPatches.size === 0) return;
		const fns = [...pendingPatches.values()];
		pendingPatches.clear();
		sync.update((d) => {
			for (const fn of fns) fn(d);
		});
	}

	function patchDebounced(key: string, fn: (d: OverlayState) => void, delayMs = 70) {
		pendingPatches.set(key, fn);
		if (patchTimer) clearTimeout(patchTimer);
		patchTimer = setTimeout(() => {
			patchTimer = null;
			if (!disposed) flushPendingPatches();
		}, delayMs);
	}

	function updateState(fn: (d: OverlayState) => void) {
		flushPendingPatches();
		sync.update(fn);
	}

	// BeatKhana! credentials persistence & upcoming matches
	const BK_CREDS_STORAGE_KEY = 'bssc_beatkhana_creds_v1';
	const BK_PKCE_STORAGE_KEY = 'bssc_beatkhana_pkce_v1';
	let upcomingBkMatches = $state<any[]>([]);
	let loadingUpcoming = $state(false);
	let savingBkCreds = $state(false);
	let bkCredsSavedAt = $state<string | null>(null);
	const enrichSeq: Record<PlayerSlot, number> = { p1: 0, p2: 0 };

	function persistBkLocalCreds(bk: OverlayState['beatkhana']) {
		if (!browser) return;
		try {
			localStorage.setItem(
				BK_CREDS_STORAGE_KEY,
				JSON.stringify({ ...bk, authToken: '', refreshToken: '', oauthClientSecret: '' })
			);
		} catch {
			// Ignore storage errors
		}
	}

	async function apiPostJson(
		url: string,
		body: unknown,
		fallbackErr: string
	): Promise<{ ok: boolean; data: any }> {
		try {
			const res = await fetch(url, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body)
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				notify(data?.error ?? fallbackErr);
				return { ok: false, data };
			}
			return { ok: true, data };
		} catch {
			notify(fallbackErr);
			return { ok: false, data: null };
		}
	}

	function selectActiveAndSyncDraftEnd(d: OverlayState, mapId: string | null) {
		selectActiveMap(d, mapId);
		if (mapId) endMapId = mapId;
	}

	async function enrichPlayerStats(slot: PlayerSlot, query: string, expectedName?: string) {
		const reqId = ++enrichSeq[slot];
		try {
			const res = await fetch(`/api/player/${encodeURIComponent(query)}`);
			if (!res.ok || disposed || reqId !== enrichSeq[slot]) return;
			const data = await res.json();
			if (!data?.player || disposed || reqId !== enrichSeq[slot]) return;
			updateState((d) => {
				const target = d[slot];
				if (expectedName && target.name.toLowerCase() !== expectedName.toLowerCase()) return;
				target.source = data.player.source;
				target.country = data.player.country || target.country;
				target.pp = data.player.pp ?? target.pp;

				const incomingIds = collectNumericIds(data.player.scoresaberId, data.player.platformIds);
				if (incomingIds.length > 0) {
					if (!/^\d+$/.test(String(target.scoresaberId ?? '').trim())) {
						target.scoresaberId = incomingIds[0];
					}
					target.platformIds = collectNumericIds(target.platformIds, incomingIds);
				}
				if ((!target.avatarUrl || target.avatarUrl === DEFAULT_FALLBACK_AVATAR) && data.player.avatarUrl) {
					target.avatarUrl = data.player.avatarUrl;
				}
			});
		} catch {
			// Best-effort enrichment
		}
	}

	// Throttle high-frequency TournamentAssistant realtimeScore broadcasts to ~8Hz
	let lastTelemetryPushMs = 0;
	let pendingTelemetry: PendingTelemetry | null = null;
	let telemetryFlushTimer: ReturnType<typeof setTimeout> | null = null;

	function clearTelemetryQueue() {
		if (telemetryFlushTimer) {
			clearTimeout(telemetryFlushTimer);
			telemetryFlushTimer = null;
		}
		pendingTelemetry = null;
		lastTelemetryPushMs = 0;
	}

	function needsPlatformId(player: PlayerInfo, incomingId?: string): boolean {
		if (!incomingId || !/^\d+$/.test(incomingId)) return false;
		return (
			!(player.platformIds ?? []).includes(incomingId) ||
			!/^\d+$/.test(String(player.scoresaberId ?? '').trim())
		);
	}

	function flushPendingTelemetry() {
		if (telemetryFlushTimer) {
			clearTimeout(telemetryFlushTimer);
			telemetryFlushTimer = null;
		}
		if (!pendingTelemetry || disposed) return;
		const batch = pendingTelemetry;
		pendingTelemetry = null;
		lastTelemetryPushMs = performance.now();

		const need1 = needsPlatformId(sync.state.p1, batch.p1PlatformId);
		const need2 = needsPlatformId(sync.state.p2, batch.p2PlatformId);
		if (!need1 && !need2) {
			sync.updateTelemetry(batch.p1, batch.p2);
			return;
		}

		updateState((d) => {
			if (batch.p1) d.gameplay.p1Telemetry = batch.p1;
			if (batch.p2) d.gameplay.p2Telemetry = batch.p2;
			for (const [slot, id, needed] of [
				['p1', batch.p1PlatformId, need1],
				['p2', batch.p2PlatformId, need2]
			] as const) {
				if (needed && id) {
					if (!/^\d+$/.test(String(d[slot].scoresaberId ?? '').trim())) d[slot].scoresaberId = id;
					d[slot].platformIds = [id, ...(d[slot].platformIds ?? []).filter((x) => x !== id)];
				}
			}
		});
	}

	const bkBridge = createBeatKhanaBridge({
		onOverlayData: (bkOverlay) => {
			let enrich = { p1EnrichQuery: null as string | null, p2EnrichQuery: null as string | null };
			let p1Expected = '';
			let p2Expected = '';
			updateState((d) => {
				enrich = applyBeatKhanaOverlayToState(d, bkOverlay, $state.snapshot(sync.discordRolls));
				p1Expected = d.p1.name;
				p2Expected = d.p2.name;
			});
			bkBridge.setSwapSides(Boolean(sync.state.beatkhana.swapSides));
			if (enrich.p1EnrichQuery) enrichPlayerStats('p1', enrich.p1EnrichQuery, p1Expected);
			if (enrich.p2EnrichQuery) enrichPlayerStats('p2', enrich.p2EnrichQuery, p2Expected);
		},
		onRealtimeScores: (updates) => {
			pendingTelemetry = { ...(pendingTelemetry ?? {}), ...updates };
			const elapsed = performance.now() - lastTelemetryPushMs;
			if (elapsed >= 120) {
				flushPendingTelemetry();
			} else if (!telemetryFlushTimer) {
				telemetryFlushTimer = setTimeout(flushPendingTelemetry, Math.max(16, 120 - elapsed));
			}
		},
		onResetTelemetry: () => {
			clearTelemetryQueue();
			updateState((d) => {
				d.gameplay.p1Telemetry = emptyTelemetry();
				d.gameplay.p2Telemetry = emptyTelemetry();
			});
		},
		onTaMapHash: (hash) => {
			const matched = sync.state.maps.find((m) => m.hash.toUpperCase() === hash.toUpperCase());
			if (matched && sync.state.activeMapId !== matched.id) {
				updateState((d) => selectActiveAndSyncDraftEnd(d, matched.id));
			}
		},
		onCastersUpdate: (live) => sync.publishCastersLive(live)
	});

	$effect(() => {
		bkBridge.setSwapSides(Boolean(sync.state.beatkhana.swapSides));
	});

	let previewFiles = $state<PreviewFileInfo[]>([]);
	let loadingPreviews = $state(false);
	let playerQueries = $state<Record<PlayerSlot, string>>({ p1: '', p2: '' });
	let fetchingPlayers = $state<Record<PlayerSlot, boolean>>({ p1: false, p2: false });
	let uploadingPool = $state(false);
	let cdMinutes = $state(5);
	let cdSeconds = $state(0);
	let cdTargetInput = $state('');

	let endMapId = $state(sync.state.mapEnd.currentResult.mapId);
	let endForm = $state({
		p1: { ...sync.state.mapEnd.currentResult.p1 },
		p2: { ...sync.state.mapEnd.currentResult.p2 }
	});
	let endWinnerMode = $state<'auto' | 'p1' | 'p2' | 'draw'>('auto');

	const resultSig = (r: PlayedMapResult) =>
		`${r.mapId}|${r.winner}|${r.p1.accuracy}|${r.p1.score}|${r.p1.misses}|${r.p1.badCuts}|${r.p1.fullCombo}|${r.p2.accuracy}|${r.p2.score}|${r.p2.misses}|${r.p2.badCuts}|${r.p2.fullCombo}`;

	$effect(() => {
		const maps = sync.state.maps;
		if (maps.length > 0 && !maps.some((m) => m.id === endMapId)) {
			endMapId = (maps.find((m) => m.id === sync.state.activeMapId) ?? maps[0]).id;
		}
	});

	let lastSyncedResultSig = resultSig(sync.state.mapEnd.currentResult);
	$effect(() => {
		const cur = sync.state.mapEnd.currentResult;
		const sig = resultSig(cur);
		if (sig === lastSyncedResultSig) return;
		lastSyncedResultSig = sig;
		if (sync.state.maps.some((m) => m.id === cur.mapId)) endMapId = cur.mapId;
		endForm = { p1: { ...cur.p1 }, p2: { ...cur.p2 } };
		endWinnerMode = 'auto';
	});

	const overlayUrl = $derived(browser ? `${window.location.origin}/overlay` : '/overlay');

	const SCENES: { id: SceneId; label: string; key: string }[] = [
		{ id: 'waiting', label: 'Waiting', key: '1' },
		{ id: 'picksbans', label: 'Picks & Bans', key: '2' },
		{ id: 'preview', label: 'Map Preview', key: '3' },
		{ id: 'gameplay', label: 'Gameplay', key: '4' },
		{ id: 'mapend', label: 'Map End', key: '5' },
		{ id: 'matchend', label: 'Match End', key: '6' },
		{ id: 'casters', label: 'Casters', key: '7' }
	];

	const TABS: { id: TabId; label: string }[] = [
		{ id: 'draft', label: 'Map Pool & Draft' },
		{ id: 'match', label: 'Match & Players' },
		{ id: 'waiting', label: 'Waiting Screen' },
		{ id: 'preview', label: 'Map Preview (.mp4)' },
		{ id: 'mapend', label: 'Map & Match End' },
		{ id: 'beatkhana', label: 'BeatKhana!' },
		{ id: 'casters', label: 'Casters' },
		{ id: 'spotify', label: 'Spotify' }
	];

	function notify(message: string) {
		statusToast = message;
		if (toastTimer) clearTimeout(toastTimer);
		toastTimer = setTimeout(() => {
			statusToast = null;
			toastTimer = null;
		}, 2600);
	}

	async function copyText(text: string, okMsg: string, errMsg: string) {
		try {
			await navigator.clipboard.writeText(text);
			if (okMsg) notify(okMsg);
			return true;
		} catch {
			notify(errMsg);
			return false;
		}
	}

	async function copyOverlayUrl() {
		if (await copyText(overlayUrl, '', 'Copy failed — select URL manually')) {
			copiedUrl = true;
			if (copiedUrlTimer) clearTimeout(copiedUrlTimer);
			copiedUrlTimer = setTimeout(() => {
				copiedUrl = false;
				copiedUrlTimer = null;
			}, 1600);
		}
	}

	async function refreshPreviews() {
		loadingPreviews = true;
		try {
			const res = await fetch('/api/previews');
			if (res.ok && !disposed) {
				const data = await res.json();
				previewFiles = Array.isArray(data.files) ? data.files : [];
			}
		} catch {
			if (!disposed) previewFiles = [];
		} finally {
			if (!disposed) loadingPreviews = false;
		}
	}

	async function lookupPlayer(slot: PlayerSlot) {
		const q = playerQueries[slot].trim();
		if (!q) return;
		const reqId = ++enrichSeq[slot];
		fetchingPlayers[slot] = true;
		try {
			const res = await fetch(`/api/player/${encodeURIComponent(q)}`);
			const data = await res.json();
			if (disposed || reqId !== enrichSeq[slot]) return;
			if (!res.ok || !data.player) {
				notify(data.error ?? 'Player not found on ScoreSaber or BeatLeader');
				return;
			}
			const uniqueIds = collectNumericIds(data.player.scoresaberId, data.player.platformIds);
			updateState((d) => {
				Object.assign(d[slot], {
					scoresaberId: data.player.scoresaberId,
					platformIds: uniqueIds,
					source: data.player.source,
					name: data.player.name,
					avatarUrl: data.player.avatarUrl || DEFAULT_FALLBACK_AVATAR,
					country: data.player.country,
					pp: data.player.pp
				});
			});
			notify(
				`Loaded ${data.player.name} from ${data.player.source === 'beatleader' ? 'BeatLeader' : 'ScoreSaber'}`
			);
		} catch {
			notify('Player lookup failed');
		} finally {
			if (!disposed && reqId === enrichSeq[slot]) fetchingPlayers[slot] = false;
		}
	}

	const SAFE_PFP_FALLBACK_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

	async function handlePfpUpload(slot: PlayerSlot, event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		const applyAvatar = (dataUrl: string) => {
			updateState((d) => {
				d[slot].avatarUrl = dataUrl;
			});
			notify(`Updated ${sync.state[slot].name} profile picture`);
		};
		try {
			const img = await createImageBitmap(file);
			try {
				const size = 256;
				const canvas = document.createElement('canvas');
				canvas.width = size;
				canvas.height = size;
				const ctx = canvas.getContext('2d');
				if (!ctx) return;
				const minSide = Math.min(img.width, img.height);
				ctx.drawImage(
					img,
					(img.width - minSide) / 2,
					(img.height - minSide) / 2,
					minSide,
					minSide,
					0,
					0,
					size,
					size
				);
				const dataUrl = canvas.toDataURL('image/webp', 0.9);
				applyAvatar(dataUrl);
			} finally {
				img.close();
			}
		} catch {
			if (!SAFE_PFP_FALLBACK_MIMES.has(file.type.toLowerCase()) || file.size > 256 * 1024) {
				notify('Unsupported image format (PNG/JPG/WebP/GIF only) or exceeds 256 KB limit');
				return;
			}
			const reader = new FileReader();
			reader.onload = () => {
				if (typeof reader.result === 'string' && !disposed) applyAvatar(reader.result);
			};
			reader.onerror = () => {
				if (!disposed) notify('Failed to read uploaded image file');
			};
			reader.readAsDataURL(file);
		} finally {
			input.value = '';
		}
	}

	function swapPlayers() {
		++enrichSeq.p1;
		++enrichSeq.p2;
		fetchingPlayers = { p1: false, p2: false };
		updateState(swapOverlaySides);

		playerQueries = { p1: playerQueries.p2, p2: playerQueries.p1 };
		endForm = { p1: { ...endForm.p2 }, p2: { ...endForm.p1 } };
		if (endWinnerMode === 'p1') endWinnerMode = 'p2';
		else if (endWinnerMode === 'p2') endWinnerMode = 'p1';
		notify('Swapped Player 1 and Player 2');
	}

	function handleAdjustScore(slot: PlayerSlot, delta: number) {
		updateState((d) => adjustScore(d, slot, delta));
	}

	function handleToggleReplayAvailable(slot: PlayerSlot) {
		updateState((d) => toggleReplayAvailable(d, slot));
	}

	function handleResetReplays() {
		updateState(resetReplays);
		notify('Reset replay availability for both players');
	}

	function triggerReplayCall(slot: PlayerSlot, consumeQuota = true) {
		const caller = sync.state[slot];
		const activeMap = sync.state.maps.find((m) => m.id === sync.state.activeMapId) ?? null;

		updateState((d) => {
			const p = d[slot];
			if (consumeQuota && p.replaysRemaining > 0) p.replaysRemaining -= 1;
			if (consumeQuota) {
				d.gameplay.isReplay = true;
				d.gameplay.replaySide = slot === 'p1' ? 'left' : 'right';
			}
			d.lastReplayCallEvent = {
				seq: (d.lastReplayCallEvent?.seq ?? 0) + 1,
				callerSlot: slot,
				callerName: p.name,
				callerAvatar: p.avatarUrl,
				replaysRemaining: p.replaysRemaining,
				replaysMax: p.replaysMax,
				mapName: activeMap?.songName,
				mapCoverUrl: activeMap?.coverUrl,
				toBeatAccuracy: d.gameplay.toBeatAccuracy > 0 ? d.gameplay.toBeatAccuracy : undefined,
				toBeatScore: d.gameplay.toBeatScore > 0 ? d.gameplay.toBeatScore : undefined,
				roundName: d.roundName
			};
		});
		notify(
			consumeQuota
				? `${caller.name} called a replay (${sync.state[slot].replaysRemaining} left)`
				: `Previewed Replay Call animation (${caller.name})`
		);
	}

	// === BREAK / TIMEOUT CONTROLS ===
	let breakDurationSec = $state(300);
	let breakBusy = $state(false);
	let breakStatusHint = $state('');
	let breakClockNow = $state(Date.now());

	$effect(() => {
		const bt = sync.state.breakTimeout;
		if (!bt.active || bt.kind === 'technical' || !bt.endsAtMs) return;
		const endsAt = bt.endsAtMs;
		const isManual = bt.source === 'manual';
		const check = () => {
			const now = Date.now();
			breakClockNow = now;
			if (now >= endsAt) {
				clearInterval(tick);
				if (isManual) {
					updateState((d) => {
						if (d.breakTimeout.source === 'manual' && d.breakTimeout.endsAtMs === endsAt) {
							d.breakTimeout.active = false;
							d.breakTimeout.endsAtMs = null;
						}
					});
				}
			}
		};
		breakClockNow = Date.now();
		if (breakClockNow >= endsAt) {
			if (isManual) {
				updateState((d) => {
					if (d.breakTimeout.source === 'manual' && d.breakTimeout.endsAtMs === endsAt) {
						d.breakTimeout.active = false;
						d.breakTimeout.endsAtMs = null;
					}
				});
			}
			return;
		}
		const tick = setInterval(check, 1000);
		return () => clearInterval(tick);
	});

	const breakIsIndefinite = $derived(
		sync.state.breakTimeout.active &&
			(sync.state.breakTimeout.kind === 'technical' || sync.state.breakTimeout.endsAtMs == null)
	);
	const breakRemainingSec = $derived.by(() => {
		const bt = sync.state.breakTimeout;
		if (!bt.active || bt.kind === 'technical' || !bt.endsAtMs) return 0;
		return Math.max(0, Math.ceil((bt.endsAtMs - breakClockNow) / 1000));
	});
	const breakIsActive = $derived(breakIsIndefinite || breakRemainingSec > 0);

	async function startBreakTimeout(
		kind: 'team' | 'technical',
		slot: PlayerSlot | null = null,
		durationSeconds = breakDurationSec
	) {
		if (breakBusy) return;
		breakBusy = true;
		breakStatusHint = '';
		try {
			const now = Date.now();
			if (kind === 'technical') {
				if (
					sync.state.breakTimeout.active &&
					sync.state.breakTimeout.source === 'beatkhana' &&
					sync.state.beatkhana.enabled &&
					bkBridge.hasLiveMatch
				) {
					await bkBridge.endTimeout().catch(() => {});
				}
				updateState((d) => {
					d.breakTimeout = buildManualTechnicalBreak(now, DEFAULT_FALLBACK_AVATAR);
				});
				breakStatusHint = 'Local technical break (no timer, not synced to BeatKhana!)';
				notify('Started Technical Break (no timer)');
				return;
			}

			const dur = Math.max(15, Math.min(3600, Math.round(durationSeconds || 300)));
			const label = slot ? sync.state[slot].name : 'Team Break';

			if (sync.state.beatkhana.enabled && bkBridge.hasLiveMatch) {
				const bkRes = await bkBridge.callTimeout({
					kind: 'team',
					slot,
					durationSeconds: dur,
					override: true
				});
				if (bkRes.syncedToBeatKhana) {
					breakStatusHint = 'Synced to BeatKhana! (match:callTimeout)';
					notify(`Started ${formatDuration(dur)} break for ${label} on BeatKhana!`);
					return;
				}
				breakStatusHint = `Local overlay break (BeatKhana!: ${bkRes.error ?? 'not synced'})`;
			} else {
				breakStatusHint = 'Local overlay break (connect BeatKhana! for remote sync)';
			}

			updateState((d) => {
				d.breakTimeout = buildManualTeamBreak(d, slot, dur, now, DEFAULT_FALLBACK_AVATAR);
			});
			notify(`Started ${formatDuration(dur)} break (${label})`);
		} finally {
			breakBusy = false;
		}
	}

	function handleExtendBreakTimeout(extraSec = 60) {
		let res: { ok: boolean; reason?: string } = { ok: false };
		updateState((d) => {
			res = extendManualBreakTimeout(d, extraSec);
		});
		if (res.ok) notify(`Extended break by +${formatDuration(extraSec)}`);
		else if (res.reason) notify(res.reason);
	}

	async function endBreakTimeout() {
		if (breakBusy) return;
		breakBusy = true;
		try {
			if (
				sync.state.beatkhana.enabled &&
				bkBridge.hasLiveMatch &&
				sync.state.breakTimeout.source === 'beatkhana'
			) {
				const bkRes = await bkBridge.endTimeout();
				breakStatusHint = bkRes.syncedToBeatKhana
					? 'Ended on BeatKhana! (match:endTimeout)'
					: `Dismissed locally (BeatKhana!: ${bkRes.error ?? 'not synced'})`;
			}
			updateState(clearBreakTimeout);
			notify('Ended break / timeout');
		} finally {
			breakBusy = false;
		}
	}

	// === MATCH FLOW SEQUENCER ===
	function handleSelectFlowPreset(presetId: string) {
		let presetName: string | undefined;
		updateState((d) => {
			const res = selectFlowPreset(d, presetId);
			presetName = res.presetName;
		});
		if (presetName) notify(`Selected flow: ${presetName}`);
	}

	function handleToggleFlipFlow() {
		updateState((d) => {
			d.draftFlow.flipped = !d.draftFlow.flipped;
		});
		notify(sync.state.draftFlow.flipped ? 'Flow flipped (P2 starts)' : 'Flow standard (P1 starts)');
	}

	function handleApplyCurrentFlowStep(mapId: string) {
		let res: ReturnType<typeof applyCurrentFlowStep> = { ok: false };
		updateState((d) => {
			res = applyCurrentFlowStep(d, mapId);
			if (d.activeMapId) endMapId = d.activeMapId;
		});
		if (!res.ok) {
			if (res.reason) notify(res.reason);
			return;
		}
		if (res.announcedProtect) announceDiscordProtect(res.announcedProtect.slot, res.announcedProtect.map);
	}

	function handleUndoLastFlowStep() {
		if (sync.state.draftFlow.history.length === 0) return;
		let nextMapId: string | null = null;
		updateState((d) => {
			const res = undoLastFlowStep(d);
			nextMapId = res.nextActiveMapId;
		});
		if (nextMapId) endMapId = nextMapId;
		notify('Undid last draft step');
	}

	function handleMarkMapPlayed() {
		if (!sync.state.draftFlow.awaitingMapPlay) return;
		updateState((d) => {
			d.draftFlow.awaitingMapPlay = false;
		});
		notify('Map marked played — next draft step revealed');
	}

	function handleAddCustomStep(action: DraftActionType, actor: PlayerSlot) {
		updateState((d) => addCustomStep(d, action, actor));
	}

	function handleRemoveCustomStep(index: number) {
		updateState((d) => removeCustomStep(d, index));
	}

	function handleMoveCustomStep(index: number, delta: -1 | 1) {
		updateState((d) => moveCustomStep(d, index, delta));
	}

	function setMapDifficulty(mapId: string, difficulty: PoolMap['difficulty']) {
		updateState((d) => {
			const map = d.maps.find((m) => m.id === mapId);
			if (!map) return;
			map.difficulty = difficulty;
			if (d.mapEnd.currentResult.mapId === mapId) d.mapEnd.currentResult.difficulty = difficulty;
		});
	}

	function toggleMapModifier(mapId: string, code: string) {
		updateState((d) => {
			const map = d.maps.find((m) => m.id === mapId);
			if (!map) return;
			map.modifiers = toggleModifierList(map.modifiers, code);
			if (d.mapEnd.currentResult.mapId === mapId) d.mapEnd.currentResult.modifiers = [...map.modifiers];
		});
	}

	function clearMapModifiers(mapId: string) {
		updateState((d) => {
			const map = d.maps.find((m) => m.id === mapId);
			if (!map) return;
			map.modifiers = [];
			if (d.mapEnd.currentResult.mapId === mapId) d.mapEnd.currentResult.modifiers = [];
		});
	}

	function handleToggleProtect(mapId: string, slot: PlayerSlot) {
		let announced: { slot: PlayerSlot; map: PoolMap } | null = null;
		updateState((d) => {
			announced = toggleProtect(d, mapId, slot).announcedProtect;
		});
		if (announced) {
			const { slot: s, map } = announced;
			announceDiscordProtect(s, map);
		}
	}

	function handleSetMapStatus(
		mapId: string,
		kind: 'pick' | 'ban' | 'tb' | 'clear',
		slot: PlayerSlot | null = null
	) {
		updateState((d) => {
			setMapStatus(d, mapId, kind, slot);
			if (d.activeMapId) endMapId = d.activeMapId;
		});
	}

	function handleResetDraftOnly() {
		updateState(resetDraftOnly);
		notify('Map draft reset to Step 1');
	}

	function reloadQualifiersPool() {
		updateState((d) => {
			d.poolName = 'BSSC QUALIFIERS';
			d.maps = cloneQualifiersMaps();
			selectActiveAndSyncDraftEnd(d, d.maps[0]?.id ?? null);
			resetDraftFields(d);
		});
		notify('Reloaded BSSC Qualifiers pool');
	}

	async function handleBplistUpload(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		uploadingPool = true;
		try {
			const pl = JSON.parse(await file.text());
			const rawSongs: any[] = Array.isArray(pl.songs) ? pl.songs : [];
			if (rawSongs.length === 0) {
				notify('Playlist contains no songs');
				return;
			}

			const songHashes = rawSongs.map((s) => {
				const rawHash = String(s.hash ?? '').trim();
				if (/^[a-fA-F0-9]{40}$/.test(rawHash)) return rawHash.toUpperCase();
				const stripped = String(s.levelid ?? s.levelId ?? '').trim().replace(/^custom_level_/i, '');
				return /^[a-fA-F0-9]{40}$/.test(stripped) ? stripped.toUpperCase() : '';
			});

			const metas: any[] = new Array(rawSongs.length).fill(null);
			let cursor = 0;
			await Promise.all(
				Array.from({ length: Math.min(4, rawSongs.length) }, async () => {
					while (cursor < rawSongs.length) {
						const idx = cursor++;
						const hash = songHashes[idx];
						if (hash.length === 40) {
							try {
								const r = await fetch(`/api/beatsaver/hash/${hash.toLowerCase()}`, {
									signal: AbortSignal.timeout(6000)
								});
								if (r.ok) metas[idx] = await r.json();
							} catch {
								// Fallback to .bplist metadata
							}
						}
					}
				})
			);

			const usedIds = new Set<string>();
			const enriched: PoolMap[] = rawSongs.map((s, i) => {
				const hash = songHashes[i];
				const meta = metas[i];
				const reqDiff = s.difficulties?.[0] ?? { characteristic: 'Standard', name: 'ExpertPlus' };
				const targetChar = String(reqDiff.characteristic ?? 'Standard').toLowerCase();
				const targetDiff = normalizeDiff(reqDiff.name);
				const ver =
					meta?.versions?.find((v: any) => String(v.hash).toUpperCase() === hash) ?? meta?.versions?.[0];
				const diff =
					ver?.diffs?.find(
						(d: any) =>
							String(d.characteristic ?? '').toLowerCase() === targetChar &&
							normalizeDiff(d.difficulty) === targetDiff
					) ??
					ver?.diffs?.find((d: any) => normalizeDiff(d.difficulty) === targetDiff) ??
					ver?.diffs?.[0];

				const characteristic = String(diff?.characteristic ?? reqDiff.characteristic ?? 'Standard');
				const diffName = normalizeDiff(diff?.difficulty ?? reqDiff.name ?? 'ExpertPlus');

				let mapId = hash || `${s.songName || 'map'}-${i}`;
				if (usedIds.has(mapId)) {
					mapId = `${mapId}-${characteristic}-${diffName}`;
					let suffix = 2;
					while (usedIds.has(mapId)) mapId = `${hash || 'map'}-${characteristic}-${diffName}-${suffix++}`;
				}
				usedIds.add(mapId);

				return {
					id: mapId,
					hash,
					key: String(meta?.id ?? (String(s.key ?? '').trim() || '—')),
					songName: meta?.metadata?.songName ?? s.songName ?? 'Unknown Map',
					songSubName: meta?.metadata?.songSubName ?? '',
					songAuthorName: meta?.metadata?.songAuthorName ?? s.songAuthorName ?? '',
					levelAuthorName: meta?.metadata?.levelAuthorName ?? s.levelAuthorName ?? 'Unknown',
					coverUrl: ver?.coverURL ?? DEFAULT_FALLBACK_AVATAR,
					characteristic,
					difficulty: diffName,
					modifiers: [],
					bpm: meta?.metadata?.bpm ?? 0,
					duration: meta?.metadata?.duration ?? 0,
					njs: diff?.njs ?? 0,
					nps: diff?.nps ? Math.round(diff.nps * 100) / 100 : 0,
					notes: diff?.notes ?? 0,
					stars: diff?.stars ?? null,
					status: 'available',
					actionedBy: null,
					pickOrder: null,
					protectedBy: null,
					winner: null,
					previewFile: null
				};
			});

			updateState((d) => {
				d.poolName = pl.playlistTitle || file.name.replace(/\.bplist$/i, '');
				d.maps = enriched;
				selectActiveAndSyncDraftEnd(d, enriched[0]?.id ?? null);
				resetDraftFields(d);
			});
			notify(`Loaded ${enriched.length} maps from ${pl.playlistTitle || file.name}`);
		} catch {
			notify('Failed to parse .bplist file');
		} finally {
			uploadingPool = false;
			input.value = '';
		}
	}

	// === WAITING COUNTDOWN CONTROLS ===
	function toDatetimeLocalValue(ms: number): string {
		const d = new Date(ms);
		const p = (n: number) => String(n).padStart(2, '0');
		return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
	}

	function formatLocalMatchTime(ms: number | null | undefined): string {
		if (!ms || !Number.isFinite(ms)) return '';
		const d = new Date(ms);
		const now = new Date();
		const sameDay =
			d.getFullYear() === now.getFullYear() &&
			d.getMonth() === now.getMonth() &&
			d.getDate() === now.getDate();
		return sameDay
			? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
			: d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
	}

	function setCountdownDuration(totalSec: number, autoStart = false) {
		const safeSec = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0));
		cdMinutes = Math.floor(safeSec / 60);
		cdSeconds = safeSec % 60;
		updateState((d) => {
			d.waiting.countdown.remainingSeconds = safeSec;
			d.waiting.countdown.running = autoStart;
			d.waiting.countdown.startedAtMs = autoStart ? Date.now() : null;
			d.waiting.countdown.targetTimeMs = null;
		});
	}

	function setCountdownUntil(targetMs: number, sourceLabel?: string) {
		if (!Number.isFinite(targetMs) || targetMs <= 0) {
			notify('Enter a valid target date & time');
			return;
		}
		const remainingSec = Math.max(0, Math.ceil((targetMs - Date.now()) / 1000));
		cdMinutes = Math.floor(remainingSec / 60);
		cdSeconds = remainingSec % 60;
		cdTargetInput = toDatetimeLocalValue(targetMs);
		updateState((d) => {
			d.waiting.countdown.remainingSeconds = remainingSec;
			d.waiting.countdown.targetTimeMs = remainingSec > 0 ? targetMs : null;
			d.waiting.countdown.startedAtMs = remainingSec > 0 ? Date.now() : null;
			d.waiting.countdown.running = remainingSec > 0;
		});
		const timeLabel = formatLocalMatchTime(targetMs);
		notify(
			remainingSec > 0
				? `Timer running until ${timeLabel}${sourceLabel ? ` (${sourceLabel})` : ''}`
				: `Target time (${timeLabel}) already passed — timer set to 00:00`
		);
	}

	function toggleCountdown() {
		updateState((d) => {
			const cd = d.waiting.countdown;
			if (cd.running && cd.targetTimeMs) {
				cd.remainingSeconds = Math.max(0, Math.ceil((cd.targetTimeMs - Date.now()) / 1000));
				cd.running = false;
				cd.startedAtMs = null;
				cd.targetTimeMs = null;
			} else if (cd.running && cd.startedAtMs) {
				cd.remainingSeconds = Math.max(
					0,
					cd.remainingSeconds - Math.max(0, Math.floor((Date.now() - cd.startedAtMs) / 1000))
				);
				cd.running = false;
				cd.startedAtMs = null;
				cd.targetTimeMs = null;
			} else {
				cd.running = true;
				cd.startedAtMs = Date.now();
				cd.targetTimeMs = null;
			}
		});
	}

	// === MAP END PUSH ===
	function handlePushMapResult(opts: { addPoint: boolean; switchScene: boolean }) {
		const result = buildPlayedResult(sync.state, endMapId, endForm, endWinnerMode);
		updateState((d) => pushMapResult(d, result, opts));
		notify(opts.addPoint ? 'Map result recorded & score updated' : 'Map End screen updated');
	}

	function handleRemoveHistoryEntry(idx: number) {
		let ok = false;
		updateState((d) => {
			ok = removeHistoryEntry(d, idx);
		});
		if (ok) notify('Removed map from series log & adjusted score');
	}

	function handleClearSeriesLog() {
		updateState(clearSeriesLog);
		notify('Cleared series map history & adjusted score');
	}

	// === BEATKHANA! CREDENTIALS & OAUTH 2.0 (PKCE) ===
	const bkRedirectUri = $derived(browser ? `${window.location.origin}/control` : '');

	function base64UrlEncode(bytes: Uint8Array): string {
		let bin = '';
		for (const b of bytes) bin += String.fromCharCode(b);
		return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
	}

	async function generatePkcePair() {
		const verifierBytes = crypto.getRandomValues(new Uint8Array(32));
		const verifier = base64UrlEncode(verifierBytes);
		const challenge = base64UrlEncode(
			new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
		);
		const state = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
		return { verifier, challenge, state };
	}

	async function saveBeatKhanaCredentials(silent = false, opts?: { clearToken?: boolean }) {
		flushPendingPatches();
		const snap = $state.snapshot(sync.state.beatkhana);
		persistBkLocalCreds(snap);
		savingBkCreds = true;
		try {
			const res = await fetch('/api/beatkhana/config', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ config: snap, clearToken: Boolean(opts?.clearToken) })
			});
			if (res.ok && !disposed) {
				const data = await res.json().catch(() => null);
				if (data?.config) {
					updateState((d) => {
						d.beatkhana.hasRefreshToken = Boolean(data.config.hasRefreshToken);
						d.beatkhana.hasClientSecret = Boolean(data.config.hasClientSecret);
						d.beatkhana.hasAuthToken = Boolean(data.config.hasAuthToken ?? d.beatkhana.authToken);
					});
				}
				bkCredsSavedAt = new Date().toLocaleTimeString([], {
					hour: '2-digit',
					minute: '2-digit',
					second: '2-digit'
				});
				if (!silent) notify('Saved BeatKhana! credentials to beatkhana.config.json');
			} else if (!silent) {
				notify('Saved locally, but failed to write beatkhana.config.json');
			}
		} catch {
			if (!silent) notify('Saved to browser storage (server config write failed)');
		} finally {
			if (!disposed) savingBkCreds = false;
		}
	}

	function formatQueryNotice(prefix: string, raw: string): string {
		const clean = raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 140);
		return clean ? `${prefix}: ${clean}` : prefix;
	}

	async function startBeatKhanaOAuth() {
		flushPendingPatches();
		const clientId = sync.state.beatkhana.oauthClientId.trim();
		if (!clientId) {
			notify('Enter your BeatKhana! OAuth Application Client ID first');
			return;
		}
		const apiCheck = validateBeatKhanaClientUrl(
			sync.state.beatkhana.apiUrl || 'https://api.beatkhana.com/api',
			'api'
		);
		if (!apiCheck.ok) {
			notify(`Invalid BeatKhana! API URL: ${apiCheck.error}`);
			return;
		}
		let authUrl: URL;
		try {
			authUrl = new URL(`${apiCheck.url}/oauth/authorize`);
		} catch {
			notify('Invalid BeatKhana! OAuth authorize URL');
			return;
		}
		await saveBeatKhanaCredentials(true);
		const { verifier, challenge, state } = await generatePkcePair();
		sessionStorage.setItem(BK_PKCE_STORAGE_KEY, JSON.stringify({ verifier, state, redirectUri: bkRedirectUri }));
		for (const [k, v] of Object.entries({
			response_type: 'code',
			client_id: clientId,
			redirect_uri: bkRedirectUri,
			scope: sync.state.beatkhana.oauthScopes.trim() || 'ws:read rest:read tournamentassistant',
			state,
			code_challenge: challenge,
			code_challenge_method: 'S256'
		})) {
			authUrl.searchParams.set(k, v);
		}
		window.location.href = authUrl.toString();
	}

	async function refreshBeatKhanaToken() {
		flushPendingPatches();
		const cfg = sync.state.beatkhana;
		if ((!cfg.refreshToken && !cfg.hasRefreshToken) || !cfg.oauthClientId) {
			notify('Refresh requires an OAuth Client ID and saved refresh token');
			return;
		}
		const { ok, data } = await apiPostJson(
			'/api/beatkhana/auth',
			{
				grantType: 'refresh_token',
				apiUrl: cfg.apiUrl,
				clientId: cfg.oauthClientId,
				clientSecret: cfg.oauthClientSecret,
				refreshToken: cfg.refreshToken
			},
			'Token refresh failed'
		);
		if (!ok || !data?.accessToken) return;
		updateState((d) => {
			d.beatkhana.authToken = String(data.accessToken);
			d.beatkhana.hasAuthToken = true;
			if (data.hasRefreshToken !== undefined) d.beatkhana.hasRefreshToken = Boolean(data.hasRefreshToken);
		});
		persistBkLocalCreds($state.snapshot(sync.state.beatkhana));
		bkCredsSavedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
		notify('Refreshed BeatKhana! access token & saved');
		if (sync.state.beatkhana.enabled) bkBridge.connect($state.snapshot(sync.state.beatkhana));
	}

	async function toggleBeatKhanaLive(enable: boolean) {
		updateState((d) => {
			d.beatkhana.enabled = enable;
		});
		await saveBeatKhanaCredentials(true);
		if (enable) {
			bkBridge.connect($state.snapshot(sync.state.beatkhana));
			notify('Connecting to BeatKhana! Live Mode...');
		} else {
			bkBridge.disconnect();
			notify('Switched to Manual Mode');
		}
	}

	async function reconnectBeatKhana() {
		if (!sync.state.beatkhana.enabled) {
			updateState((d) => {
				d.beatkhana.enabled = true;
			});
		}
		await saveBeatKhanaCredentials(true);
		bkBridge.connect($state.snapshot(sync.state.beatkhana));
		notify('Reconnecting BeatKhana! WebSocket & TA...');
	}

	async function fetchBeatKhanaUpcoming() {
		flushPendingPatches();
		const slug = sync.state.beatkhana.tournamentSlug.trim();
		if (!slug) {
			notify('Enter a BeatKhana! Tournament Slug first');
			return;
		}
		loadingUpcoming = true;
		try {
			const token = sync.state.beatkhana.authToken.trim();
			const authHeader = token ? (token.startsWith('Bearer ') ? token : `Bearer ${token}`) : undefined;
			const res = await fetch(
				`/api/beatkhana/upcoming?slug=${encodeURIComponent(slug)}&apiUrl=${encodeURIComponent(sync.state.beatkhana.apiUrl)}`,
				{ headers: authHeader ? { 'X-BeatKhana-Auth': authHeader } : undefined }
			);
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				notify(data.error ?? `Failed to fetch BeatKhana! tournament (HTTP ${res.status})`);
				return;
			}
			upcomingBkMatches = Array.isArray(data.upcoming) ? data.upcoming : [];
			if (data.tournamentGuid && !sync.state.beatkhana.tournamentGuid) {
				updateState((d) => {
					d.beatkhana.tournamentGuid = String(data.tournamentGuid);
				});
				await saveBeatKhanaCredentials(true);
			}
			notify(
				`Found ${upcomingBkMatches.length} upcoming match${upcomingBkMatches.length === 1 ? '' : 'es'}${data.tournamentGuid ? ' + saved Tournament GUID' : ''}`
			);
		} catch {
			notify('BeatKhana! REST lookup failed');
		} finally {
			if (!disposed) loadingUpcoming = false;
		}
	}

	function handleLoadUpcomingMatchIntoWaiting(match: any) {
		let res: ReturnType<typeof loadUpcomingMatchIntoWaiting> = { loaded: false };
		updateState((d) => {
			res = loadUpcomingMatchIntoWaiting(d, match);
		});
		if (!res.loaded) return;
		if (res.p1EnrichQuery) enrichPlayerStats('p1', res.p1EnrichQuery, res.p1Name);
		if (res.p2EnrichQuery) enrichPlayerStats('p2', res.p2EnrichQuery, res.p2Name);
		notify(`Loaded ${res.p1Name} vs ${res.p2Name} into Waiting screen`);
	}

	async function handleFollowUpcomingMatch(guid: string, label: string) {
		updateState((d) => {
			d.beatkhana.matchGuid = guid;
			d.beatkhana.enabled = true;
		});
		await saveBeatKhanaCredentials(true);
		bkBridge.connect($state.snapshot(sync.state.beatkhana));
		notify(`Following live match: ${label}`);
	}

	async function hydrateBeatKhanaCredentialsAndOAuth(
		oauthCallback: {
			code: string | null;
			state: string | null;
			error: string | null;
			errorDescription: string | null;
		} | null = null
	) {
		const [diskRes] = await Promise.all([
			fetch('/api/beatkhana/config').catch(() => null),
			sync.whenSynced(2500)
		]);
		if (disposed) return;

		let diskCfg: Record<string, any> | null = null;
		try {
			if (diskRes?.ok) {
				const data = await diskRes.json();
				if (data?.found && data.config) diskCfg = data.config;
			}
		} catch {
			// Ignore
		}
		if (disposed) return;

		let localCfg: Record<string, any> | null = null;
		try {
			const raw = localStorage.getItem(BK_CREDS_STORAGE_KEY);
			if (raw) localCfg = JSON.parse(raw);
		} catch {
			// Ignore
		}

		updateState((d) => {
			const pick = (key: string, envVal?: string) => {
				if (typeof diskCfg?.[key] === 'string' && diskCfg[key].length > 0) return diskCfg[key];
				if (typeof localCfg?.[key] === 'string' && localCfg[key].length > 0) return localCfg[key];
				return envVal || (d.beatkhana as any)[key] || '';
			};
			d.beatkhana.enabled =
				typeof diskCfg?.enabled === 'boolean'
					? diskCfg.enabled
					: typeof localCfg?.enabled === 'boolean'
						? localCfg.enabled
						: d.beatkhana.enabled;
			d.beatkhana.wsUrl = pick('wsUrl', env.PUBLIC_BK_WS_URL) || 'wss://wss.beatkhana.com';
			d.beatkhana.apiUrl = pick('apiUrl', env.PUBLIC_BK_API_URL) || 'https://api.beatkhana.com/api';
			d.beatkhana.tournamentSlug = pick('tournamentSlug', env.PUBLIC_TOURNAMENT_SLUG);
			d.beatkhana.tournamentGuid = pick('tournamentGuid', env.PUBLIC_TOURNAMENT_GUID);
			d.beatkhana.overlayGuid = pick('overlayGuid', env.PUBLIC_OVERLAY_GUID);
			d.beatkhana.matchGuid = pick('matchGuid');
			d.beatkhana.oauthClientId = pick('oauthClientId', env.PUBLIC_BK_OAUTH_CLIENT_ID);
			d.beatkhana.oauthClientSecret = pick('oauthClientSecret');
			d.beatkhana.oauthScopes =
				pick('oauthScopes', env.PUBLIC_BK_OAUTH_SCOPES) || 'ws:read rest:read tournamentassistant';
			d.beatkhana.authToken = pick('authToken');
			d.beatkhana.refreshToken = pick('refreshToken');
			d.beatkhana.hasAuthToken = Boolean(d.beatkhana.authToken || diskCfg?.hasAuthToken);
			d.beatkhana.hasRefreshToken = Boolean(diskCfg?.hasRefreshToken || d.beatkhana.refreshToken);
			d.beatkhana.hasClientSecret = Boolean(diskCfg?.hasClientSecret || d.beatkhana.oauthClientSecret);
		});

		const oauthCode = oauthCallback?.code ?? null;
		const oauthState = oauthCallback?.state ?? null;
		const oauthError = oauthCallback?.error ?? null;

		if (oauthError) {
			activeTab = 'beatkhana';
			notify(formatQueryNotice('BeatKhana! OAuth error', oauthCallback?.errorDescription || oauthError));
			return;
		}

		if (oauthCode) {
			activeTab = 'beatkhana';
			let pkce: { verifier?: string; state?: string; redirectUri?: string } | null = null;
			try {
				const rawPkce = sessionStorage.getItem(BK_PKCE_STORAGE_KEY);
				if (rawPkce) pkce = JSON.parse(rawPkce);
				sessionStorage.removeItem(BK_PKCE_STORAGE_KEY);
			} catch {
				pkce = null;
			}
			if (!pkce?.state || !oauthState || pkce.state !== oauthState) {
				notify('BeatKhana! OAuth state mismatch — please try signing in again');
				return;
			}
			const cfg = sync.state.beatkhana;
			const { ok, data } = await apiPostJson(
				'/api/beatkhana/auth',
				{
					grantType: 'authorization_code',
					code: oauthCode,
					redirectUri: pkce.redirectUri || `${window.location.origin}/control`,
					codeVerifier: pkce.verifier || '',
					clientId: cfg.oauthClientId,
					clientSecret: cfg.oauthClientSecret,
					apiUrl: cfg.apiUrl
				},
				'BeatKhana! OAuth code exchange failed'
			);
			if (disposed || !ok || !data?.accessToken) return;
			updateState((d) => {
				d.beatkhana.authToken = String(data.accessToken);
				d.beatkhana.hasAuthToken = true;
				if (data.hasRefreshToken !== undefined) d.beatkhana.hasRefreshToken = Boolean(data.hasRefreshToken);
			});
			persistBkLocalCreds($state.snapshot(sync.state.beatkhana));
			bkCredsSavedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
			notify('Signed in with BeatKhana! & saved token');
			if (sync.state.beatkhana.enabled) bkBridge.connect($state.snapshot(sync.state.beatkhana));
			return;
		}

		const bk = sync.state.beatkhana;
		if (bk.enabled && (Boolean(bk.tournamentGuid && bk.overlayGuid && bk.authToken) || Boolean(bk.matchGuid))) {
			bkBridge.connect($state.snapshot(bk));
		}
	}

	// Discord Protect Announcer & Spotify state
	let discordEnabled = $state(false);
	let discordChannelId = $state('');
	let discordBotTokenInput = $state('');
	let discordHasToken = $state(false);
	let discordTokenMasked = $state('');
	let discordChannelStatus = $state<{ ok: boolean; channelName: string | null; error: string | null } | null>(null);
	let savingDiscordCreds = $state(false);

	let spotifyEnabled = $state(false);
	let spotifyClientId = $state('');
	let spotifyClientSecretInput = $state('');
	let spotifyHasClientSecret = $state(false);
	let spotifySecretMasked = $state('');
	let spotifyRedirectUri = $state('');
	let spotifySuggestedRedirectUri = $state('');
	let spotifyHasRefreshToken = $state(false);
	let spotifyHasPlaybackControl = $state(false);
	let spotifyAccountName = $state<string | null>(null);
	let savingSpotify = $state(false);
	let connectingSpotify = $state(false);
	let showSpotifyManual = $state(false);
	let manualSpotifyCode = $state('');

	function toggleCornerOverlayScene(target: 'casters' | 'spotify', sceneId: SceneId) {
		updateState((d) => {
			const cur = d[target].cornerScenes ?? [];
			d[target].cornerScenes = cur.includes(sceneId) ? cur.filter((s) => s !== sceneId) : [...cur, sceneId];
		});
	}

	function setSpotifyCornerPosition(sceneId: SceneId, position: CornerPosition) {
		updateState((d) => {
			d.spotify.cornerLayouts = {
				...(d.spotify.cornerLayouts ?? {}),
				[sceneId]: getDefaultSpotifyCornerLayout(sceneId, position)
			};
		});
	}

	function setSpotifyCornerOffset(sceneId: SceneId, axis: 'offsetX' | 'offsetY', rawValue: string) {
		const parsed = Number.parseInt(rawValue, 10);
		if (Number.isNaN(parsed)) return;
		const clamped = axis === 'offsetX' ? Math.max(-960, Math.min(1920, parsed)) : Math.max(-540, Math.min(1080, parsed));
		patchDebounced(`sp-${sceneId}-${axis}`, (d) => {
			const current = resolveSpotifyCornerLayout(d.spotify, sceneId);
			d.spotify.cornerLayouts = {
				...(d.spotify.cornerLayouts ?? {}),
				[sceneId]: { ...current, [axis]: clamped }
			};
		});
	}

	function resetAllSpotifyLayouts() {
		updateState((d) => {
			d.spotify.cornerPosition = 'bottom-right';
			d.spotify.cornerLayouts = createDefaultSpotifyCornerLayouts('bottom-right');
		});
	}

	function applySpotifyConfigResponse(data: any) {
		if (data?.config) {
			spotifyEnabled = Boolean(data.config.enabled);
			spotifyClientId = String(data.config.clientId ?? '');
			spotifyHasClientSecret = Boolean(data.config.hasClientSecret);
			spotifySecretMasked = String(data.config.clientSecretMasked ?? '');
			spotifyHasRefreshToken = Boolean(data.config.hasRefreshToken);
			spotifyHasPlaybackControl = Boolean(data.config.hasPlaybackControl);
			spotifyAccountName = data.config.accountName ? String(data.config.accountName) : null;
			spotifySuggestedRedirectUri = String(data.config.suggestedRedirectUri ?? '');
			spotifyRedirectUri = String(data.config.redirectUri ?? '').trim() || spotifySuggestedRedirectUri;
		}
		if (data?.live) sync.setSpotifyLive(data.live);
	}

	async function loadSpotifyConfig() {
		try {
			const res = await fetch('/api/spotify/config');
			if (res.ok && !disposed) applySpotifyConfigResponse(await res.json());
		} catch {
			// Best-effort
		}
	}

	async function saveSpotifyConfig(action: 'save' | 'poll' | 'disconnect' = 'save') {
		savingSpotify = true;
		const payload =
			action === 'save'
				? {
						action: 'save',
						enabled: spotifyEnabled,
						clientId: spotifyClientId.trim(),
						clientSecret: spotifyClientSecretInput.trim(),
						redirectUri: spotifyRedirectUri.trim()
					}
				: { action };
		const { ok, data } = await apiPostJson('/api/spotify/config', payload, 'Failed to update Spotify configuration');
		savingSpotify = false;
		if (!ok || disposed) return;
		applySpotifyConfigResponse(data);
		if (action === 'save') {
			spotifyClientSecretInput = '';
			notify('Saved spotify.config.json');
		} else if (action === 'disconnect') {
			notify('Disconnected Spotify account');
		} else {
			notify(
				data?.live?.track
					? `Spotify: ${data.live.track.title} (${data.live.track.isPlaying ? 'Playing' : 'Paused'})`
					: data?.live?.error ?? `Spotify status: ${data?.live?.status ?? 'idle'}`
			);
		}
	}

	async function connectSpotifyAccount() {
		connectingSpotify = true;
		const { ok, data } = await apiPostJson(
			'/api/spotify/auth',
			{
				action: 'start',
				clientId: spotifyClientId.trim(),
				clientSecret: spotifyClientSecretInput.trim() || undefined,
				redirectUri: spotifyRedirectUri.trim()
			},
			'Failed to start Spotify OAuth'
		);
		connectingSpotify = false;
		if (!ok || !data?.authorizeUrl) return;
		const safeAuthorizeUrl = validateSpotifyAuthorizeUrl(data.authorizeUrl);
		if (!safeAuthorizeUrl) {
			notify('Blocked invalid Spotify OAuth redirect URL');
			return;
		}
		spotifyClientSecretInput = '';
		window.location.href = safeAuthorizeUrl;
	}

	async function submitManualSpotifyCode() {
		if (!manualSpotifyCode.trim()) return;
		connectingSpotify = true;
		const { ok, data } = await apiPostJson(
			'/api/spotify/auth',
			{ action: 'exchange_code', codeOrUrl: manualSpotifyCode.trim(), redirectUri: spotifyRedirectUri.trim() },
			'Failed to exchange Spotify code'
		);
		connectingSpotify = false;
		if (!ok || disposed) return;
		applySpotifyConfigResponse(data);
		manualSpotifyCode = '';
		showSpotifyManual = false;
		notify('Spotify account connected');
	}

	function applyDiscordConfigResponse(data: any) {
		if (data?.config) {
			discordEnabled = Boolean(data.config.enabled);
			discordChannelId = String(data.config.announceChannelId ?? '');
			discordHasToken = Boolean(data.config.hasToken);
			discordTokenMasked = String(data.config.tokenMasked ?? '');
		}
		if (data?.channelCheck) discordChannelStatus = data.channelCheck;
	}

	async function loadDiscordConfig(verify = false) {
		try {
			const res = await fetch(`/api/discord/config${verify ? '?verify=1' : ''}`);
			if (res.ok && !disposed) applyDiscordConfigResponse(await res.json());
		} catch {
			// Best-effort
		}
	}

	async function saveDiscordConfig(action: 'save' | 'verify' = 'save') {
		savingDiscordCreds = true;
		const payload =
			action === 'save'
				? {
						action: 'save',
						enabled: discordEnabled,
						announceChannelId: discordChannelId.trim(),
						botToken: discordBotTokenInput.trim()
					}
				: { action: 'verify' };
		const { ok, data } = await apiPostJson('/api/discord/config', payload, 'Failed to update Discord protect bot');
		savingDiscordCreds = false;
		if (!ok || disposed) return;
		applyDiscordConfigResponse(data);
		discordBotTokenInput = '';
		notify(
			action === 'verify'
				? data?.channelCheck?.ok
					? `Verified Discord channel #${data.channelCheck.channelName}`
					: data?.channelCheck?.error ?? 'Channel check failed'
				: 'Saved discord.config.json'
		);
	}

	async function toggleDiscordEnabled() {
		discordEnabled = !discordEnabled;
		await saveDiscordConfig('save');
	}

	async function announceDiscordProtect(slot: PlayerSlot | null, map: PoolMap) {
		if (!discordEnabled) return;
		const resolvedSlot: PlayerSlot = slot === 'p2' ? 'p2' : 'p1';
		try {
			const res = await fetch('/api/discord/protect', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					slot: resolvedSlot,
					playerName: sync.state[resolvedSlot].name,
					mapName: map.songName,
					mapCode: map.key
				})
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok || data?.error) notify(data?.error ?? 'Failed to post protect message to Discord');
		} catch {
			// Non-blocking
		}
	}

	function triggerSideSelectAnimation(winnerSlot: PlayerSlot = 'p1') {
		const rollsSnap = $state.snapshot(sync.discordRolls);
		updateState((d) => {
			d.lastSideSelectEvent = buildSideSelectEvent(d, winnerSlot, rollsSnap);
		});
		notify(`Triggered Team 1 Side Selection (${sync.state[winnerSlot].name})`);
	}

	async function postDiscordRollAction(payload: Record<string, unknown>) {
		const { ok, data } = await apiPostJson('/api/discord/rolls', payload, 'Failed to reach /api/discord/rolls');
		if (ok && data?.rolls) sync.setDiscordRolls(data.rolls);
	}

	function toggleExcludeCaster(userId: string) {
		if (sync.state.casters.mockEnabled || userId.startsWith('mock-')) return;
		updateState((d) => {
			const cur = d.casters.excludedUserIds ?? [];
			if (cur.includes(userId)) {
				d.casters.excludedUserIds = cur.filter((id) => id !== userId);
			} else {
				d.casters.excludedUserIds = [...cur, userId];
				if (d.casters.slot1UserId === userId) d.casters.slot1UserId = null;
				if (d.casters.slot2UserId === userId) d.casters.slot2UserId = null;
			}
		});
	}

	function assignCasterSlot(slot: 1 | 2, userId: string) {
		if (sync.state.casters.mockEnabled || userId.startsWith('mock-')) return;
		updateState((d) => {
			d.casters.excludedUserIds = (d.casters.excludedUserIds ?? []).filter((id) => id !== userId);
			const key = slot === 1 ? 'slot1UserId' : 'slot2UserId';
			const other = slot === 1 ? 'slot2UserId' : 'slot1UserId';
			if (d.casters[other] === userId) d.casters[other] = d.casters[key];
			d.casters[key] = d.casters[key] === userId ? null : userId;
		});
	}

	function resetConfirmResetAll() {
		if (confirmResetTimer) {
			clearTimeout(confirmResetTimer);
			confirmResetTimer = null;
		}
		confirmResetAll = false;
	}

	function handleResetAllClick() {
		if (!confirmResetAll) {
			confirmResetAll = true;
			confirmResetTimer = setTimeout(() => {
				confirmResetAll = false;
				confirmResetTimer = null;
			}, 3500);
			return;
		}
		resetConfirmResetAll();
		resetAllState();
	}

	function resetAllState() {
		flushPendingPatches();
		clearTelemetryQueue();
		playerQueries = { p1: '', p2: '' };
		fetchingPlayers = { p1: false, p2: false };
		endWinnerMode = 'auto';
		breakStatusHint = '';
		const preserved = buildResetOverlay($state.snapshot(sync.state));
		sync.resetAll((fresh) => {
			fresh.beatkhana = preserved.beatkhana;
			fresh.casters = preserved.casters;
			fresh.spotify = preserved.spotify;
		});
		endMapId = sync.state.activeMapId ?? sync.state.maps[0]?.id ?? '';
		notify('Reset match state (kept BeatKhana!, Casters & Spotify settings)');
	}

	onMount(() => {
		let oauthCallback: {
			code: string | null;
			state: string | null;
			error: string | null;
			errorDescription: string | null;
		} | null = null;

		if (browser && window.location.search) {
			const params = new URLSearchParams(window.location.search);
			const code = params.get('code');
			const state = params.get('state');
			const error = params.get('error');
			const errorDescription = params.get('error_description');
			const tabParam = params.get('tab');
			const spotifyOk = params.get('spotify');
			const spotifyErr = params.get('spotify_error');

			if (code || error) {
				oauthCallback = { code, state, error, errorDescription };
			}
			if (tabParam === 'spotify' || spotifyOk || spotifyErr) {
				activeTab = 'spotify';
				if (spotifyOk === 'connected') notify('Spotify account connected');
				else if (spotifyErr) notify(formatQueryNotice('Spotify auth error', spotifyErr));
			}
			if (
				code ||
				state ||
				error ||
				errorDescription ||
				tabParam === 'spotify' ||
				spotifyOk ||
				spotifyErr
			) {
				window.history.replaceState(null, '', window.location.pathname);
			}
		}

		sync.connect();
		refreshPreviews();
		hydrateBeatKhanaCredentialsAndOAuth(oauthCallback);
		loadDiscordConfig();
		loadSpotifyConfig();

		const onKey = (e: KeyboardEvent) => {
			if (!e.altKey || e.ctrlKey || e.metaKey) return;
			const t = e.target as HTMLElement | null;
			if (t && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable)) return;
			const match = SCENES.find((s) => e.code === `Digit${s.key}` || s.key === e.key);
			if (match) {
				e.preventDefault();
				sync.setScene(match.id);
			}
		};
		window.addEventListener('keydown', onKey);
		return () => {
			disposed = true;
			window.removeEventListener('keydown', onKey);
			if (toastTimer) clearTimeout(toastTimer);
			if (copiedUrlTimer) clearTimeout(copiedUrlTimer);
			if (patchTimer) clearTimeout(patchTimer);
			resetConfirmResetAll();
			clearTelemetryQueue();
			pendingPatches.clear();
			bkBridge.disconnect();
			sync.destroy();
		};
	});
</script>

<div class="desk">
	<header class="desk-header">
		<div class="desk-brand">
			<div class="brand-mark"><img src="/saba-mark-black.png" alt="BSSC" /></div>
			<div>
				<div class="brand-title display">BSSC Control Desk</div>
				<div class="brand-sub">Live Broadcast Operator</div>
			</div>
		</div>
		<div class="row-wrap">
			<div class="conn-pill" class:online={sync.connected}>
				<span class="conn-dot"></span>
				<span>{sync.connected ? 'WebSocket Live' : 'Reconnecting'}</span>
			</div>
			<button class="btn" onclick={copyOverlayUrl}>{copiedUrl ? 'Copied OBS URL' : 'Copy OBS URL'}</button>
			<a class="btn" href="/overlay" target="_blank" rel="noreferrer">Open /overlay</a>
			<button class="btn" onclick={() => (showLivePreview = !showLivePreview)}>
				{showLivePreview ? 'Hide Preview' : 'Show Preview'}
			</button>
			<button
				class="btn danger"
				onclick={handleResetAllClick}
				onblur={resetConfirmResetAll}
			>
				{confirmResetAll ? 'Confirm Reset All?' : 'Reset All'}
			</button>
		</div>
	</header>

	<section class="switcher-bar">
		<div class="row-wrap">
			{#each SCENES as sc}
				<button
					class="scene-btn"
					class:active={sync.state.scene === sc.id}
					aria-pressed={sync.state.scene === sc.id}
					onclick={() => sync.setScene(sc.id)}
				>
					<span class="scene-key tabular">Alt+{sc.key}</span>
					<span class="scene-name display">{sc.label}</span>
				</button>
			{/each}
		</div>
		<div class="row-wrap">
			<label class="inline-field">
				<span>Transition</span>
				<select
					value={sync.state.transition}
					onchange={(e) => {
						const v = (e.target as HTMLSelectElement).value as TransitionStyle;
						updateState((d) => { d.transition = v; });
					}}
				>
					<option value="stinger">Saba Stinger</option>
					<option value="shutter">Shutter Wipe</option>
					<option value="cut">Instant Cut</option>
				</select>
			</label>
			<button
				class="btn winter-toggle"
				class:active-toggle={sync.state.theme === 'winter'}
				aria-pressed={sync.state.theme === 'winter'}
				onclick={() => {
					const nextTheme = sync.state.theme === 'winter' ? 'default' : 'winter';
					updateState((d) => { d.theme = nextTheme; });
					notify(nextTheme === 'winter' ? 'Winter Edition enabled' : 'Default theme restored');
				}}
				title="Toggle Winter Edition broadcast theme on the live overlay"
			>
				<WinterCrystalIcon size={14} />
				<span>Winter Edition</span>
			</button>
			{#if breakIsActive}
				<div class="live-break-pill tabular">
					<span class="lbp-dot"></span>
					<span>
						{breakIsIndefinite
							? 'TECHNICAL BREAK'
							: `BREAK ${formatDuration(breakRemainingSec)} (${sync.state.breakTimeout.callerName})`}
					</span>
					<button class="btn danger small" disabled={breakBusy} onclick={endBreakTimeout}>End Break</button>
				</div>
			{/if}
			{#if sync.state.draftFlow.awaitingMapPlay}
				<button
					class="btn primary"
					onclick={handleMarkMapPlayed}
					title="Reveal the next draft step on the overlay after the picked map has been played"
				>
					Map Played
				</button>
			{/if}
			<button class="btn primary" onclick={() => sync.setScene(sync.state.scene)}>Replay Transition</button>
		</div>
	</section>

	<div class="workspace" class:with-preview={showLivePreview}>
		<div class="controls-column">
			<div class="tab-bar" role="tablist" aria-label="Control desk sections">
				{#each TABS as t}
					{@const suffix =
						t.id === 'beatkhana' && sync.state.beatkhana.enabled
							? ' (Live)'
							: t.id === 'casters' && sync.castersLive.members.length > 0
								? ` (${sync.castersLive.members.length})`
								: t.id === 'spotify' && sync.spotifyLive.status === 'playing'
									? ' (Live)'
									: ''}
					<button
						role="tab"
						aria-selected={activeTab === t.id}
						class:active={activeTab === t.id}
						onclick={() => (activeTab = t.id)}
					>
						{t.label}{suffix}
					</button>
				{/each}
			</div>

			{#if activeTab === 'draft'}
				<DraftTab
					overlay={sync.state}
					discordRolls={sync.discordRolls}
					{uploadingPool}
					onUpdateState={updateState}
					onNotify={notify}
					onHandleBplistUpload={handleBplistUpload}
					onReloadQualifiersPool={reloadQualifiersPool}
					onMarkMapPlayed={handleMarkMapPlayed}
					onTriggerSideSelectAnimation={triggerSideSelectAnimation}
					onUndoLastFlowStep={handleUndoLastFlowStep}
					onResetDraftOnly={handleResetDraftOnly}
					onPostDiscordRollAction={postDiscordRollAction}
					onSelectFlowPreset={handleSelectFlowPreset}
					onToggleFlipFlow={handleToggleFlipFlow}
					onAddCustomStep={handleAddCustomStep}
					onRemoveCustomStep={handleRemoveCustomStep}
					onMoveCustomStep={handleMoveCustomStep}
					onApplyCurrentFlowStep={handleApplyCurrentFlowStep}
					onSelectActiveMap={(mapId, songName) => {
						updateState((d) => selectActiveAndSyncDraftEnd(d, mapId));
						notify(`Active map set to ${songName}`);
					}}
					onSetMapDifficulty={setMapDifficulty}
					onToggleMapModifier={toggleMapModifier}
					onClearMapModifiers={clearMapModifiers}
					onToggleProtect={handleToggleProtect}
					onSetMapStatus={handleSetMapStatus}
				/>
			{:else if activeTab === 'match'}
				<MatchTab
					overlay={sync.state}
					bind:playerQueries
					{fetchingPlayers}
					bind:breakDurationSec
					{breakBusy}
					{breakStatusHint}
					{breakIsActive}
					{breakIsIndefinite}
					{breakRemainingSec}
					bkLiveMatchConnected={sync.state.beatkhana.enabled && bkBridge.hasLiveMatch}
					bkTimeoutAvailability={bkBridge.timeoutAvailability}
					onUpdateState={updateState}
					onPatchDebounced={patchDebounced}
					onSwapPlayers={swapPlayers}
					onAdjustScore={handleAdjustScore}
					onToggleReplayAvailable={handleToggleReplayAvailable}
					onTriggerReplayCall={triggerReplayCall}
					onLookupPlayer={lookupPlayer}
					onHandlePfpUpload={handlePfpUpload}
					onResetReplays={handleResetReplays}
					onStartBreakTimeout={startBreakTimeout}
					onExtendBreakTimeout={handleExtendBreakTimeout}
					onEndBreakTimeout={endBreakTimeout}
				/>
			{:else if activeTab === 'waiting'}
				<WaitingTab
					overlay={sync.state}
					bind:cdMinutes
					bind:cdSeconds
					bind:cdTargetInput
					onPatchDebounced={patchDebounced}
					onSetScene={(scene) => sync.setScene(scene)}
					onSetCountdownDuration={setCountdownDuration}
					onSetCountdownUntil={setCountdownUntil}
					onToggleCountdown={toggleCountdown}
					onNotify={notify}
					{formatLocalMatchTime}
				/>
			{:else if activeTab === 'preview'}
				<PreviewTab
					overlay={sync.state}
					{previewFiles}
					{loadingPreviews}
					onUpdateState={updateState}
					onPatchDebounced={patchDebounced}
					onRefreshPreviews={refreshPreviews}
					onSetScene={(scene) => sync.setScene(scene)}
				/>
			{:else if activeTab === 'mapend'}
				<MapEndTab
					overlay={sync.state}
					bind:endMapId
					bind:endForm
					bind:endWinnerMode
					onPushMapResult={handlePushMapResult}
					onRemoveHistoryEntry={handleRemoveHistoryEntry}
					onClearSeriesLog={handleClearSeriesLog}
					onSetScene={(scene) => sync.setScene(scene)}
				/>
			{:else if activeTab === 'beatkhana'}
				<BeatKhanaTab
					overlay={sync.state}
					wsStatus={bkBridge.wsStatus}
					wsMessage={bkBridge.wsMessage}
					taStatus={bkBridge.taStatus}
					taMessage={bkBridge.taMessage}
					{savingBkCreds}
					{loadingUpcoming}
					{bkCredsSavedAt}
					{bkRedirectUri}
					{upcomingBkMatches}
					onUpdateState={updateState}
					onPatchDebounced={patchDebounced}
					onNotify={notify}
					onSetScene={(scene) => sync.setScene(scene)}
					onToggleBeatKhanaLive={toggleBeatKhanaLive}
					onReconnectBeatKhana={reconnectBeatKhana}
					onSaveBeatKhanaCredentials={saveBeatKhanaCredentials}
					onStartBeatKhanaOAuth={startBeatKhanaOAuth}
					onRefreshBeatKhanaToken={refreshBeatKhanaToken}
					onFetchBeatKhanaUpcoming={fetchBeatKhanaUpcoming}
					onLoadUpcomingMatchIntoWaiting={handleLoadUpcomingMatchIntoWaiting}
					onSetCountdownUntil={setCountdownUntil}
					onFollowUpcomingMatch={handleFollowUpcomingMatch}
					{formatLocalMatchTime}
				/>
			{:else if activeTab === 'casters'}
				<CastersTab
					overlay={sync.state}
					castersLive={sync.castersLive}
					scenes={SCENES}
					bind:discordEnabled
					bind:discordChannelId
					bind:discordBotTokenInput
					{discordHasToken}
					{discordTokenMasked}
					{discordChannelStatus}
					{savingDiscordCreds}
					onUpdateState={updateState}
					onPatchDebounced={patchDebounced}
					onSetScene={(scene) => sync.setScene(scene)}
					onToggleCornerOverlayScene={toggleCornerOverlayScene}
					onToggleExcludeCaster={toggleExcludeCaster}
					onAssignCasterSlot={assignCasterSlot}
					onSaveDiscordConfig={saveDiscordConfig}
					onToggleDiscordEnabled={toggleDiscordEnabled}
				/>
			{:else if activeTab === 'spotify'}
				<SpotifyTab
					overlay={sync.state}
					spotifyLive={sync.spotifyLive}
					scenes={SCENES}
					bind:spotifyEnabled
					bind:spotifyClientId
					bind:spotifyClientSecretInput
					{spotifyHasClientSecret}
					{spotifySecretMasked}
					bind:spotifyRedirectUri
					{spotifySuggestedRedirectUri}
					{spotifyHasRefreshToken}
					{spotifyHasPlaybackControl}
					{spotifyAccountName}
					{savingSpotify}
					{connectingSpotify}
					bind:showSpotifyManual
					bind:manualSpotifyCode
					onUpdateState={updateState}
					onToggleCornerOverlayScene={toggleCornerOverlayScene}
					onSetSpotifyCornerPosition={setSpotifyCornerPosition}
					onSetSpotifyCornerOffset={setSpotifyCornerOffset}
					onResetAllSpotifyLayouts={resetAllSpotifyLayouts}
					onSaveSpotifyConfig={saveSpotifyConfig}
					onConnectSpotifyAccount={connectSpotifyAccount}
					onSubmitManualSpotifyCode={submitManualSpotifyCode}
					onCopyText={copyText}
				/>
			{/if}
		</div>

		{#if showLivePreview}
			<aside class="monitor-column">
				<div class="monitor-head">
					<span class="display">Program Output</span>
					<span class="monitor-scene">{sync.state.scene}</span>
				</div>
				<div class="monitor-frame"><iframe src="/overlay?monitor=1" title="Live BSSC Overlay Preview"></iframe></div>
				<div class="monitor-foot">
					<span>1920 × 1080 / Live WebSocket mirror</span>
					<a href="/overlay" target="_blank" rel="noreferrer">Pop out</a>
				</div>
			</aside>
		{/if}
	</div>

	{#if statusToast}<div class="toast" role="status" aria-live="polite">{statusToast}</div>{/if}
</div>
