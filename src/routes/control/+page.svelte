<script lang="ts">
	import { onMount } from 'svelte';
	import { browser } from '$app/environment';
	import { env } from '$env/dynamic/public';
	import {
		createDefaultCornerLayouts,
		getDefaultCornerLayout,
		getFixedCasterSpot,
		resolveCornerLayout
	} from '$lib/casters';
	import {
		createDefaultSpotifyCornerLayouts,
		getDefaultSpotifyCornerLayout,
		resolveSpotifyCornerLayout
	} from '$lib/spotify';
	import { createOverlaySync } from '$lib/client/sync.svelte';
	import { QUALIFIERS_MAPS } from '$lib/defaultState';
	import {
		DRAFT_FLOW_PRESETS,
		canApplyStepToMap,
		computeSyncedFlowStepIndex,
		countRemainingManualProtects,
		createDraftFlowFromPreset,
		formatStepShort,
		getCurrentStep,
		getEffectiveSteps
	} from '$lib/draftFlows';
	import {
		BEAT_SABER_MODIFIERS,
		DIFFICULTY_OPTIONS,
		toggleModifierList
	} from '$lib/modifiers';
	import {
		lightOptions,
		saberOptions,
		syncOptions,
		type ReplayLightMode,
		type ReplaySaberModel,
		type ReplaySyncKind
	} from '$lib/replayOptions';
	import { formatDuration, formatDurationMs as formatSpotifyMs } from '$lib/format';
	import { createBeatKhanaBridge } from '$lib/services/beatkhanaClient.svelte';
	import {
		DEFAULT_FALLBACK_AVATAR,
		applyBeatKhanaOverlayToState,
		emptyTelemetry,
		normalizeDiff,
		parseMatchStartTimeMs,
		resolveMatchSides
	} from '$lib/services/beatkhanaProcessor';
	import type {
		CornerPosition,
		DraftActionType,
		LivePlayerTelemetry,
		PlayedMapResult,
		PlayerSlot,
		PoolMap,
		PreviewFileInfo,
		SceneId,
		TransitionStyle
	} from '$lib/types';

	const sync = createOverlaySync('control');

	let activeTab = $state<'draft' | 'match' | 'waiting' | 'preview' | 'mapend' | 'beatkhana' | 'casters' | 'spotify'>('draft');
	let showLivePreview = $state(true);
	let showFlowEditor = $state(false);
	let showManualOverride = $state(false);
	let showBkAdvanced = $state(false);
	let editingMapId = $state<string | null>(null);
	let copiedUrl = $state(false);
	let statusToast = $state<string | null>(null);
	let toastTimer: ReturnType<typeof setTimeout> | null = null;

	// BeatKhana! credentials persistence & upcoming matches
	const BK_CREDS_STORAGE_KEY = 'bssc_beatkhana_creds_v1';
	const BK_PKCE_STORAGE_KEY = 'bssc_beatkhana_pkce_v1';
	let upcomingBkMatches = $state<any[]>([]);
	let loadingUpcoming = $state(false);
	let savingBkCreds = $state(false);
	let bkCredsSavedAt = $state<string | null>(null);

	const enrichSeq: Record<PlayerSlot, number> = { p1: 0, p2: 0 };

	// Enrich BeatKhana player rank/PP/country via ScoreSaber (BeatLeader fallback)
	async function enrichPlayerStats(slot: PlayerSlot, query: string, expectedName?: string) {
		const reqId = ++enrichSeq[slot];
		try {
			const res = await fetch(`/api/player/${encodeURIComponent(query)}`);
			if (!res.ok || reqId !== enrichSeq[slot]) return;
			const data = await res.json();
			if (!data?.player || reqId !== enrichSeq[slot]) return;
			sync.update((d) => {
				const target = slot === 'p1' ? d.p1 : d.p2;
				if (expectedName && target.name.toLowerCase() !== expectedName.toLowerCase()) {
					return;
				}
				target.source = data.player.source;
				target.country = data.player.country || target.country;
				target.globalRank = data.player.globalRank ?? target.globalRank;
				target.countryRank = data.player.countryRank ?? target.countryRank;
				target.pp = data.player.pp ?? target.pp;

				const incomingIds: string[] = [
					String(data.player.scoresaberId ?? '').trim(),
					...(Array.isArray(data.player.platformIds)
						? data.player.platformIds.map((id: unknown) => String(id ?? '').trim())
						: [])
				].filter((id) => /^\d+$/.test(id));

				if (incomingIds.length > 0) {
					if (!/^\d+$/.test(String(target.scoresaberId ?? '').trim())) {
						target.scoresaberId = incomingIds[0];
					}
					const merged = [...(target.platformIds ?? [])];
					for (const id of incomingIds) {
						if (!merged.includes(id)) merged.push(id);
					}
					target.platformIds = merged;
				}
				if (
					(!target.avatarUrl || target.avatarUrl === DEFAULT_FALLBACK_AVATAR) &&
					data.player.avatarUrl
				) {
					target.avatarUrl = data.player.avatarUrl;
				}
			});
		} catch {
			// Enrichment is best-effort
		}
	}

	// Throttle high-frequency TournamentAssistant realtimeScore broadcasts to ~8Hz with merge + trailing flush
	let lastTelemetryPushMs = 0;
	let pendingTelemetry: {
		p1?: LivePlayerTelemetry;
		p2?: LivePlayerTelemetry;
		p1PlatformId?: string;
		p2PlatformId?: string;
	} | null = null;
	let telemetryFlushTimer: ReturnType<typeof setTimeout> | null = null;

	function flushPendingTelemetry() {
		if (telemetryFlushTimer) {
			clearTimeout(telemetryFlushTimer);
			telemetryFlushTimer = null;
		}
		if (!pendingTelemetry) return;
		const batch = pendingTelemetry;
		pendingTelemetry = null;
		lastTelemetryPushMs = performance.now();
		const needsP1Id =
			Boolean(batch.p1PlatformId && /^\d+$/.test(batch.p1PlatformId)) &&
			(sync.state.p1.platformIds?.[0] !== batch.p1PlatformId ||
				!/^\d+$/.test(String(sync.state.p1.scoresaberId ?? '').trim()));
		const needsP2Id =
			Boolean(batch.p2PlatformId && /^\d+$/.test(batch.p2PlatformId)) &&
			(sync.state.p2.platformIds?.[0] !== batch.p2PlatformId ||
				!/^\d+$/.test(String(sync.state.p2.scoresaberId ?? '').trim()));

		if (!needsP1Id && !needsP2Id) {
			sync.updateTelemetry(batch.p1, batch.p2);
			return;
		}

		sync.update((d) => {
			if (batch.p1) d.gameplay.p1Telemetry = batch.p1;
			if (batch.p2) d.gameplay.p2Telemetry = batch.p2;
			if (needsP1Id && batch.p1PlatformId) {
				if (!/^\d+$/.test(String(d.p1.scoresaberId ?? '').trim())) {
					d.p1.scoresaberId = batch.p1PlatformId;
				}
				const rest = (d.p1.platformIds ?? []).filter((id) => id !== batch.p1PlatformId);
				d.p1.platformIds = [batch.p1PlatformId, ...rest];
			}
			if (needsP2Id && batch.p2PlatformId) {
				if (!/^\d+$/.test(String(d.p2.scoresaberId ?? '').trim())) {
					d.p2.scoresaberId = batch.p2PlatformId;
				}
				const rest = (d.p2.platformIds ?? []).filter((id) => id !== batch.p2PlatformId);
				d.p2.platformIds = [batch.p2PlatformId, ...rest];
			}
		});
	}

	const bkBridge = createBeatKhanaBridge({
		onOverlayData: (bkOverlay) => {
			let enrich = { p1EnrichQuery: null as string | null, p2EnrichQuery: null as string | null };
			let p1Expected = '';
			let p2Expected = '';
			sync.update((d) => {
				enrich = applyBeatKhanaOverlayToState(d, bkOverlay, $state.snapshot(sync.discordRolls));
				p1Expected = d.p1.name;
				p2Expected = d.p2.name;
			});
			bkBridge.setSwapSides(Boolean(sync.state.beatkhana.swapSides));
			if (enrich.p1EnrichQuery) enrichPlayerStats('p1', enrich.p1EnrichQuery, p1Expected);
			if (enrich.p2EnrichQuery) enrichPlayerStats('p2', enrich.p2EnrichQuery, p2Expected);
		},
		onRealtimeScores: (updates) => {
			const next = { ...(pendingTelemetry ?? {}) };
			if (updates.p1 !== undefined) next.p1 = updates.p1;
			if (updates.p2 !== undefined) next.p2 = updates.p2;
			if (updates.p1PlatformId !== undefined) next.p1PlatformId = updates.p1PlatformId;
			if (updates.p2PlatformId !== undefined) next.p2PlatformId = updates.p2PlatformId;
			pendingTelemetry = next;

			const elapsed = performance.now() - lastTelemetryPushMs;
			if (elapsed >= 120) {
				flushPendingTelemetry();
			} else if (!telemetryFlushTimer) {
				telemetryFlushTimer = setTimeout(flushPendingTelemetry, Math.max(16, 120 - elapsed));
			}
		},
		onResetTelemetry: () => {
			if (telemetryFlushTimer) {
				clearTimeout(telemetryFlushTimer);
				telemetryFlushTimer = null;
			}
			pendingTelemetry = null;
			sync.update((d) => {
				d.gameplay.p1Telemetry = emptyTelemetry();
				d.gameplay.p2Telemetry = emptyTelemetry();
			});
		},
		onTaMapHash: (hash) => {
			const matched = sync.state.maps.find((m) => m.hash.toUpperCase() === hash.toUpperCase());
			if (matched && sync.state.activeMapId !== matched.id) {
				sync.update((d) => {
					d.activeMapId = matched.id;
					d.gameplay.p1Telemetry = emptyTelemetry();
					d.gameplay.p2Telemetry = emptyTelemetry();
				});
				endMapId = matched.id;
			}
		},
		onCastersUpdate: (live) => {
			sync.publishCastersLive(live);
		}
	});

	// Local preview files discovered in static/previews/
	let previewFiles = $state<PreviewFileInfo[]>([]);
	let loadingPreviews = $state(false);

	// ScoreSaber lookup fields
	let p1Query = $state('');
	let p2Query = $state('');
	let fetchingPlayer = $state<PlayerSlot | null>(null);

	// Bplist upload state
	let uploadingPool = $state(false);

	// Countdown editor inputs
	let cdMinutes = $state(5);
	let cdSeconds = $state(0);
	let cdTargetInput = $state('');

	// Map End editor local draft
	let endMapId = $state(sync.state.mapEnd.currentResult.mapId);
	let endP1Acc = $state(sync.state.mapEnd.currentResult.p1.accuracy);
	let endP1Score = $state(sync.state.mapEnd.currentResult.p1.score);
	let endP1Misses = $state(sync.state.mapEnd.currentResult.p1.misses);
	let endP1BadCuts = $state(sync.state.mapEnd.currentResult.p1.badCuts);
	let endP1Fc = $state(sync.state.mapEnd.currentResult.p1.fullCombo);

	let endP2Acc = $state(sync.state.mapEnd.currentResult.p2.accuracy);
	let endP2Score = $state(sync.state.mapEnd.currentResult.p2.score);
	let endP2Misses = $state(sync.state.mapEnd.currentResult.p2.misses);
	let endP2BadCuts = $state(sync.state.mapEnd.currentResult.p2.badCuts);
	let endP2Fc = $state(sync.state.mapEnd.currentResult.p2.fullCombo);
	let endWinnerMode = $state<'auto' | 'p1' | 'p2' | 'draw'>('auto');

	// Keep Map End selector pointed at a valid map when pools reload or WS state syncs
	$effect(() => {
		const maps = sync.state.maps;
		if (maps.length > 0 && !maps.some((m) => m.id === endMapId)) {
			const active = maps.find((m) => m.id === sync.state.activeMapId) ?? maps[0];
			endMapId = active.id;
		}
	});

	// Keep Map End form inputs in sync whenever currentResult changes from BeatKhana or other tabs
	let lastSyncedResultSig = JSON.stringify(sync.state.mapEnd.currentResult);
	$effect(() => {
		const cur = sync.state.mapEnd.currentResult;
		const sig = JSON.stringify(cur);
		if (sig === lastSyncedResultSig) return;
		lastSyncedResultSig = sig;
		if (sync.state.maps.some((m) => m.id === cur.mapId)) {
			endMapId = cur.mapId;
		}
		endP1Acc = cur.p1.accuracy;
		endP1Score = cur.p1.score;
		endP1Misses = cur.p1.misses;
		endP1BadCuts = cur.p1.badCuts;
		endP1Fc = cur.p1.fullCombo;
		endP2Acc = cur.p2.accuracy;
		endP2Score = cur.p2.score;
		endP2Misses = cur.p2.misses;
		endP2BadCuts = cur.p2.badCuts;
		endP2Fc = cur.p2.fullCombo;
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

	const effectiveFlowSteps = $derived(getEffectiveSteps(sync.state.draftFlow));
	const activeFlowStep = $derived(getCurrentStep(sync.state.draftFlow));
	const remainingManualProtects = $derived(
		countRemainingManualProtects(sync.state.draftFlow, sync.state.maps)
	);
	const hasLeadingProtects = $derived(sync.state.draftFlow.steps[0]?.action === 'protect');
	const isFlowComplete = $derived(
		effectiveFlowSteps.length > 0 &&
			sync.state.draftFlow.currentStepIndex >= effectiveFlowSteps.length
	);

	// Custom step builder inputs
	let newStepActor = $state<PlayerSlot>('p1');
	let newStepAction = $state<DraftActionType>('pick');

	function notify(message: string) {
		statusToast = message;
		if (toastTimer) clearTimeout(toastTimer);
		toastTimer = setTimeout(() => {
			statusToast = null;
		}, 2600);
	}

	async function copyOverlayUrl() {
		try {
			await navigator.clipboard.writeText(overlayUrl);
			copiedUrl = true;
			setTimeout(() => (copiedUrl = false), 1600);
		} catch {
			notify('Copy failed — select URL manually');
		}
	}

	async function refreshPreviews() {
		loadingPreviews = true;
		try {
			const res = await fetch('/api/previews');
			if (res.ok) {
				const data = await res.json();
				previewFiles = Array.isArray(data.files) ? data.files : [];
			}
		} catch {
			previewFiles = [];
		} finally {
			loadingPreviews = false;
		}
	}

	async function lookupPlayer(slot: PlayerSlot) {
		const q = (slot === 'p1' ? p1Query : p2Query).trim();
		if (!q) return;
		const reqId = ++enrichSeq[slot];
		fetchingPlayer = slot;
		try {
			const res = await fetch(`/api/player/${encodeURIComponent(q)}`);
			const data = await res.json();
			if (reqId !== enrichSeq[slot]) return;
			if (!res.ok || !data.player) {
				notify(data.error ?? 'Player not found on ScoreSaber or BeatLeader');
				return;
			}
			const ids = [
				String(data.player.scoresaberId ?? '').trim(),
				...(Array.isArray(data.player.platformIds)
					? data.player.platformIds.map((id: unknown) => String(id ?? '').trim())
					: [])
			].filter((id) => /^\d+$/.test(id));
			const uniqueIds = [...new Set(ids)];

			sync.update((d) => {
				const target = slot === 'p1' ? d.p1 : d.p2;
				target.scoresaberId = data.player.scoresaberId;
				target.platformIds = uniqueIds;
				target.source = data.player.source;
				target.name = data.player.name;
				target.avatarUrl = data.player.avatarUrl || DEFAULT_FALLBACK_AVATAR;
				target.country = data.player.country;
				target.globalRank = data.player.globalRank;
				target.countryRank = data.player.countryRank;
				target.pp = data.player.pp;
			});
			const srcLabel = data.player.source === 'beatleader' ? 'BeatLeader' : 'ScoreSaber';
			notify(`Loaded ${data.player.name} from ${srcLabel}`);
		} catch {
			notify('Player lookup failed');
		} finally {
			fetchingPlayer = null;
		}
	}

	async function handlePfpUpload(slot: PlayerSlot, event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		try {
			const img = await createImageBitmap(file);
			const size = 256;
			const canvas = document.createElement('canvas');
			canvas.width = size;
			canvas.height = size;
			const ctx = canvas.getContext('2d');
			if (!ctx) return;

			// Center-crop square
			const minSide = Math.min(img.width, img.height);
			const sx = (img.width - minSide) / 2;
			const sy = (img.height - minSide) / 2;
			ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
			const dataUrl = canvas.toDataURL('image/webp', 0.9);
			img.close();

			sync.update((d) => {
				const target = slot === 'p1' ? d.p1 : d.p2;
				target.avatarUrl = dataUrl;
			});
			notify(`Updated ${slot === 'p1' ? sync.state.p1.name : sync.state.p2.name} profile picture`);
		} catch {
			// Fallback to raw FileReader if createImageBitmap fails (e.g. SVG)
			const reader = new FileReader();
			reader.onload = () => {
				if (typeof reader.result === 'string') {
					sync.update((d) => {
						const target = slot === 'p1' ? d.p1 : d.p2;
						target.avatarUrl = reader.result as string;
					});
					notify(`Updated ${slot === 'p1' ? sync.state.p1.name : sync.state.p2.name} profile picture`);
				}
			};
			reader.readAsDataURL(file);
		} finally {
			input.value = '';
		}
	}

	function swapPlayers() {
		++enrichSeq.p1;
		++enrichSeq.p2;
		const swapSlot = (s: PlayerSlot | null): PlayerSlot | null =>
			s === 'p1' ? 'p2' : s === 'p2' ? 'p1' : null;
		const swapResult = (r: PlayedMapResult): PlayedMapResult => ({
			...r,
			pickedBy: r.pickedBy === 'p1' ? 'p2' : r.pickedBy === 'p2' ? 'p1' : r.pickedBy,
			p1: structuredClone(r.p2),
			p2: structuredClone(r.p1),
			winner: r.winner === 'p1' ? 'p2' : r.winner === 'p2' ? 'p1' : r.winner
		});

		sync.update((d) => {
			const prevP1 = structuredClone(d.p1);
			const prevP2 = structuredClone(d.p2);
			d.p1 = { ...prevP2, id: 'p1' };
			d.p2 = { ...prevP1, id: 'p2' };

			for (const m of d.maps) {
				m.actionedBy = swapSlot(m.actionedBy);
				m.protectedBy = swapSlot(m.protectedBy);
				m.winner = swapSlot(m.winner);
			}

			d.draftFlow.flipped = !d.draftFlow.flipped;
			if (d.beatkhana.enabled) {
				d.beatkhana.swapSides = !d.beatkhana.swapSides;
			}

			d.draftFlow.history = d.draftFlow.history.map((h) => ({
				...h,
				actor: swapSlot(h.actor),
				prevActionedBy: swapSlot(h.prevActionedBy),
				prevProtectedBy: swapSlot(h.prevProtectedBy)
			}));

			if (d.lastDraftEvent) {
				d.lastDraftEvent = {
					...d.lastDraftEvent,
					by: swapSlot(d.lastDraftEvent.by)
				};
			}

			d.mapEnd.currentResult = swapResult(d.mapEnd.currentResult);
			d.mapEnd.history = d.mapEnd.history.map(swapResult);

			const prevTel1 = structuredClone(d.gameplay.p1Telemetry);
			const prevTel2 = structuredClone(d.gameplay.p2Telemetry);
			d.gameplay.p1Telemetry = prevTel2;
			d.gameplay.p2Telemetry = prevTel1;
			if (d.gameplay.replaySide === 'left') d.gameplay.replaySide = 'right';
			else if (d.gameplay.replaySide === 'right') d.gameplay.replaySide = 'left';

			if (d.breakTimeout.active && d.breakTimeout.kind === 'team' && d.breakTimeout.callerSlot) {
				d.breakTimeout.callerSlot = swapSlot(d.breakTimeout.callerSlot);
			}
		});

		if (sync.state.beatkhana.enabled) {
			bkBridge.setSwapSides(Boolean(sync.state.beatkhana.swapSides));
		}

		// Also swap local Map End & lookup inputs
		[p1Query, p2Query] = [p2Query, p1Query];
		[endP1Acc, endP2Acc] = [endP2Acc, endP1Acc];
		[endP1Score, endP2Score] = [endP2Score, endP1Score];
		[endP1Misses, endP2Misses] = [endP2Misses, endP1Misses];
		[endP1BadCuts, endP2BadCuts] = [endP2BadCuts, endP1BadCuts];
		[endP1Fc, endP2Fc] = [endP2Fc, endP1Fc];
		if (endWinnerMode === 'p1') endWinnerMode = 'p2';
		else if (endWinnerMode === 'p2') endWinnerMode = 'p1';

		notify('Swapped Player 1 and Player 2');
	}

	function adjustScore(slot: PlayerSlot, delta: number) {
		sync.update((d) => {
			const p = slot === 'p1' ? d.p1 : d.p2;
			p.score = Math.max(0, Math.min(9, p.score + delta));
		});
	}

	function adjustReplays(slot: PlayerSlot, delta: number) {
		sync.update((d) => {
			const p = slot === 'p1' ? d.p1 : d.p2;
			p.replaysRemaining = Math.max(0, Math.min(9, (p.replaysRemaining ?? 1) + delta));
			if (p.replaysRemaining > (p.replaysMax ?? 1)) {
				p.replaysMax = p.replaysRemaining;
			}
		});
	}

	function setMaxReplays(maxVal: number) {
		const clamped = Math.max(1, Math.min(9, Math.floor(maxVal)));
		sync.update((d) => {
			d.p1.replaysMax = clamped;
			d.p2.replaysMax = clamped;
			d.p1.replaysRemaining = Math.min(d.p1.replaysRemaining, clamped);
			d.p2.replaysRemaining = Math.min(d.p2.replaysRemaining, clamped);
		});
		notify(`Max replays per player set to ${clamped}`);
	}

	function resetReplays() {
		sync.update((d) => {
			d.p1.replaysRemaining = Math.max(1, d.p1.replaysMax || 1);
			d.p2.replaysRemaining = Math.max(1, d.p2.replaysMax || 1);
			d.gameplay.isReplay = false;
			d.gameplay.replaySide = null;
			d.gameplay.toBeatAccuracy = 0;
			d.gameplay.toBeatScore = 0;
		});
		notify('Reset replay counts for both players');
	}

	function triggerReplayCall(slot: PlayerSlot, consumeQuota = true) {
		const caller = sync.state[slot];
		const opponent = sync.state[slot === 'p1' ? 'p2' : 'p1'];
		const activeMap = sync.state.maps.find((m) => m.id === sync.state.activeMapId) ?? null;

		sync.update((d) => {
			const p = d[slot];
			if (consumeQuota && p.replaysRemaining > 0) {
				p.replaysRemaining -= 1;
			}
			if (consumeQuota) {
				d.gameplay.isReplay = true;
				d.gameplay.replaySide = slot === 'p1' ? 'left' : 'right';
			}
			d.lastReplayCallEvent = {
				seq: (d.lastReplayCallEvent?.seq ?? 0) + 1,
				callerSlot: slot,
				callerName: p.name,
				callerAvatar: p.avatarUrl,
				opponentName: opponent.name,
				opponentAvatar: opponent.avatarUrl,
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

	// === 5-MINUTE BREAK / TIMEOUT CONTROLS (BeatKhana! sync + local fallback) ===
	let breakDurationSec = $state(300);
	let breakBusy = $state(false);
	let breakStatusHint = $state('');
	let breakClockNow = $state(Date.now());

	$effect(() => {
		if (!sync.state.breakTimeout.active || !sync.state.breakTimeout.endsAtMs) return;
		breakClockNow = Date.now();
		const tick = setInterval(() => {
			breakClockNow = Date.now();
		}, 250);
		return () => clearInterval(tick);
	});

	const breakRemainingSec = $derived.by(() => {
		const bt = sync.state.breakTimeout;
		if (!bt.active || !bt.endsAtMs) return 0;
		return Math.max(0, Math.ceil((bt.endsAtMs - breakClockNow) / 1000));
	});

	async function startBreakTimeout(
		kind: 'team' | 'technical',
		slot: PlayerSlot | null = null,
		durationSeconds = breakDurationSec
	) {
		if (breakBusy) return;
		breakBusy = true;
		breakStatusHint = '';
		const dur = Math.max(15, Math.min(3600, Math.round(durationSeconds || 300)));
		const label =
			kind === 'technical'
				? 'Technical Break'
				: slot === 'p1'
					? sync.state.p1.name
					: slot === 'p2'
						? sync.state.p2.name
						: 'Team Break';

		try {
			if (sync.state.beatkhana.enabled && bkBridge.hasLiveMatch) {
				const bkRes = await bkBridge.callTimeout({
					kind,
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

			const now = Date.now();
			const callerPlayer = slot === 'p1' ? sync.state.p1 : slot === 'p2' ? sync.state.p2 : null;
			sync.update((d) => {
				d.breakTimeout = {
					active: true,
					guid: `local-${now}`,
					kind,
					callerSlot: kind === 'team' ? slot : null,
					callerName: label,
					callerAvatar: callerPlayer?.avatarUrl ?? DEFAULT_FALLBACK_AVATAR,
					durationSeconds: dur,
					startedAtMs: now,
					endsAtMs: now + dur * 1000,
					source: 'manual',
					calledByName: 'Operator'
				};
			});
			notify(`Started ${formatDuration(dur)} break (${label})`);
		} finally {
			breakBusy = false;
		}
	}

	function extendBreakTimeout(extraSec = 60) {
		sync.update((d) => {
			if (!d.breakTimeout.active || !d.breakTimeout.endsAtMs) return;
			const baseEnd = Math.max(Date.now(), d.breakTimeout.endsAtMs);
			d.breakTimeout.endsAtMs = baseEnd + extraSec * 1000;
			d.breakTimeout.durationSeconds = (d.breakTimeout.durationSeconds || 300) + extraSec;
		});
		notify(`Extended break by +${formatDuration(extraSec)}`);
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
				if (bkRes.syncedToBeatKhana) {
					breakStatusHint = 'Ended on BeatKhana! (match:endTimeout)';
				} else {
					breakStatusHint = `Dismissed locally (BeatKhana!: ${bkRes.error ?? 'not synced'})`;
				}
			}
			sync.update((d) => {
				d.breakTimeout.active = false;
				d.breakTimeout.guid = null;
				d.breakTimeout.endsAtMs = null;
				d.draftFlow.bkTimeoutGuid = null;
			});
			notify('Ended break / timeout');
		} finally {
			breakBusy = false;
		}
	}

	// === MATCH FLOW SEQUENCER ===
	function selectFlowPreset(presetId: string) {
		const preset = DRAFT_FLOW_PRESETS.find((p) => p.id === presetId);
		if (!preset) return;
		sync.update((d) => {
			if (!d.beatkhana.enabled) {
				for (const m of d.maps) {
					m.status = 'available';
					m.actionedBy = null;
					m.pickOrder = null;
					m.protectedBy = null;
					m.winner = null;
				}
				d.lastDraftEvent = null;
			}
			const prevBkMatchGuid = d.draftFlow.bkMatchGuid ?? null;
			const prevBkFlowSig = d.draftFlow.bkFlowSignature ?? null;
			const prevBkMapActions = d.draftFlow.bkMapActionCount ?? 0;
			d.bestOf = preset.bestOf;
			d.draftFlow = {
				...createDraftFlowFromPreset(
					preset.id,
					d.draftFlow.flipped,
					d.draftFlow.autoTiebreaker
				),
				bkMatchGuid: prevBkMatchGuid,
				bkFlowSignature: prevBkFlowSig,
				bkMapActionCount: prevBkMapActions,
				manualProtectsDone: false
			};
			d.draftFlow.currentStepIndex = d.beatkhana.enabled
				? computeSyncedFlowStepIndex(d.draftFlow, d.maps)
				: 0;
		});
		notify(`Selected flow: ${preset.name}`);
	}

	function toggleFlipFlow() {
		sync.update((d) => {
			d.draftFlow.flipped = !d.draftFlow.flipped;
		});
		notify(sync.state.draftFlow.flipped ? 'Flow flipped (P2 starts)' : 'Flow standard (P1 starts)');
	}

	function applyCurrentFlowStep(mapId: string) {
		const step = activeFlowStep;
		if (!step) return;
		const targetMap = sync.state.maps.find((m) => m.id === mapId);
		if (!targetMap) return;
		const check = canApplyStepToMap(step, targetMap);
		if (!check.ok) {
			notify(check.reason ?? 'Cannot apply step to this map');
			return;
		}

		sync.update((d) => {
			const steps = getEffectiveSteps(d.draftFlow);
			const idx = d.draftFlow.currentStepIndex;
			const cur = steps[idx];
			const map = d.maps.find((m) => m.id === mapId);
			if (!cur || !map) return;

			// Record snapshot for clean undo
			d.draftFlow.history.push({
				stepIndex: idx,
				mapId: map.id,
				action: cur.action,
				actor: cur.actor,
				prevStatus: map.status,
				prevActionedBy: map.actionedBy,
				prevPickOrder: map.pickOrder,
				prevProtectedBy: map.protectedBy
			});

			if (cur.action === 'protect') {
				map.protectedBy = cur.actor;
				d.lastDraftEvent = {
					seq: (d.lastDraftEvent?.seq ?? 0) + 1,
					mapId: map.id,
					kind: 'protect',
					by: cur.actor
				};
			} else if (cur.action === 'ban') {
				map.status = 'banned';
				map.actionedBy = cur.actor;
				map.pickOrder = null;
				d.lastDraftEvent = {
					seq: (d.lastDraftEvent?.seq ?? 0) + 1,
					mapId: map.id,
					kind: 'ban',
					by: cur.actor
				};
			} else if (cur.action === 'pick') {
				const maxOrder = d.maps.reduce((acc, m) => Math.max(acc, m.pickOrder ?? 0), 0);
				map.status = 'picked';
				map.actionedBy = cur.actor;
				map.pickOrder = maxOrder + 1;
				if (d.activeMapId !== map.id) {
					d.gameplay.p1Telemetry = emptyTelemetry();
					d.gameplay.p2Telemetry = emptyTelemetry();
				}
				d.activeMapId = map.id;
				d.preview.mapId = map.id;
				endMapId = map.id;
				d.lastDraftEvent = {
					seq: (d.lastDraftEvent?.seq ?? 0) + 1,
					mapId: map.id,
					kind: 'pick',
					by: cur.actor
				};
			} else if (cur.action === 'tiebreaker') {
				for (const m of d.maps) {
					if (m.status === 'tiebreaker') {
						m.status = 'available';
						m.actionedBy = null;
					}
				}
				map.status = 'tiebreaker';
				map.actionedBy = null;
				map.pickOrder = null;
				if (d.activeMapId !== map.id) {
					d.gameplay.p1Telemetry = emptyTelemetry();
					d.gameplay.p2Telemetry = emptyTelemetry();
				}
				d.activeMapId = map.id;
				d.preview.mapId = map.id;
				endMapId = map.id;
				d.lastDraftEvent = {
					seq: (d.lastDraftEvent?.seq ?? 0) + 1,
					mapId: map.id,
					kind: 'tb',
					by: null
				};
			}

			const syncedNext = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
			d.draftFlow.currentStepIndex = Math.max(idx + 1, syncedNext);
			d.draftFlow.awaitingMapPlay = cur.action === 'pick';

			// Auto-assign Tiebreaker if enabled and next step is TB with exactly 1 available map left
			const nextStep = steps[d.draftFlow.currentStepIndex];
			if (!d.beatkhana.enabled && d.draftFlow.autoTiebreaker && nextStep?.action === 'tiebreaker') {
				const remaining = d.maps.filter((m) => m.status === 'available');
				if (remaining.length === 1) {
					const tbMap = remaining[0];
					d.draftFlow.history.push({
						stepIndex: d.draftFlow.currentStepIndex,
						mapId: tbMap.id,
						action: 'tiebreaker',
						actor: null,
						prevStatus: tbMap.status,
						prevActionedBy: tbMap.actionedBy,
						prevPickOrder: tbMap.pickOrder,
						prevProtectedBy: tbMap.protectedBy,
						autoAssigned: true
					});
					tbMap.status = 'tiebreaker';
					tbMap.actionedBy = null;
					tbMap.pickOrder = null;
					d.draftFlow.currentStepIndex += 1;
				}
			}
		});

		if (step.action === 'protect') {
			announceDiscordProtect(step.actor, targetMap);
		}
	}

	function undoLastFlowStep() {
		if (sync.state.draftFlow.history.length === 0) return;
		sync.update((d) => {
			const popOne = () => {
				const last = d.draftFlow.history.pop();
				if (!last) return null;
				const map = d.maps.find((m) => m.id === last.mapId);
				if (map) {
					map.status = last.prevStatus;
					map.actionedBy = last.prevActionedBy;
					map.pickOrder = last.prevPickOrder;
					map.protectedBy = last.prevProtectedBy;
				}
				if (last.action === 'protect') {
					d.draftFlow.manualProtectsDone = false;
				}
				d.draftFlow.currentStepIndex = last.stepIndex;
				return last;
			};

			const firstPopped = popOne();
			// If the last action was an auto-assigned tiebreaker, also undo the pick that triggered it
			let lastPopped = firstPopped;
			if (firstPopped?.autoAssigned && d.draftFlow.history.length > 0) {
				lastPopped = popOne() ?? firstPopped;
			}
			d.draftFlow.awaitingMapPlay = false;

			if (lastPopped) {
				d.lastDraftEvent = {
					seq: (d.lastDraftEvent?.seq ?? 0) + 1,
					mapId: lastPopped.mapId,
					kind: 'clear',
					by: null
				};
				if (lastPopped.action === 'pick' || lastPopped.action === 'tiebreaker') {
					const picked = d.maps
						.filter((m) => m.status === 'picked')
						.sort((a, b) => (a.pickOrder ?? 0) - (b.pickOrder ?? 0));
					const fallback =
						picked[picked.length - 1] ??
						d.maps.find((m) => m.status === 'tiebreaker') ??
						d.maps[0];
					if (fallback) {
						d.activeMapId = fallback.id;
						d.preview.mapId = fallback.id;
					}
				}
			}
		});
		endMapId = sync.state.activeMapId ?? sync.state.maps[0]?.id ?? '';
		notify('Undid last draft step');
	}

	function markMapPlayed() {
		if (!sync.state.draftFlow.awaitingMapPlay) return;
		sync.update((d) => {
			d.draftFlow.awaitingMapPlay = false;
		});
		notify('Map marked played — next draft step revealed');
	}

	function addCustomStep() {
		sync.update((d) => {
			d.draftFlow.presetId = 'custom';
			d.draftFlow.flowName = 'Custom Match Flow';
			d.draftFlow.steps.push({
				action: newStepAction,
				actor: newStepAction === 'tiebreaker' ? null : newStepActor
			});
		});
	}

	function removeCustomStep(index: number) {
		sync.update((d) => {
			d.draftFlow.presetId = 'custom';
			d.draftFlow.flowName = 'Custom Match Flow';
			d.draftFlow.steps.splice(index, 1);
			if (index < d.draftFlow.currentStepIndex) {
				d.draftFlow.currentStepIndex = Math.max(0, d.draftFlow.currentStepIndex - 1);
			} else if (d.draftFlow.currentStepIndex > d.draftFlow.steps.length) {
				d.draftFlow.currentStepIndex = d.draftFlow.steps.length;
			}
			d.draftFlow.history = d.draftFlow.history
				.filter((h) => h.stepIndex !== index)
				.map((h) => (h.stepIndex > index ? { ...h, stepIndex: h.stepIndex - 1 } : h));
		});
	}

	function moveCustomStep(index: number, delta: -1 | 1) {
		const target = index + delta;
		if (target < 0 || target >= sync.state.draftFlow.steps.length) return;
		sync.update((d) => {
			d.draftFlow.presetId = 'custom';
			d.draftFlow.flowName = 'Custom Match Flow';
			const arr = d.draftFlow.steps;
			const [item] = arr.splice(index, 1);
			arr.splice(target, 0, item);
			if (d.draftFlow.currentStepIndex === index) {
				d.draftFlow.currentStepIndex = target;
			} else if (d.draftFlow.currentStepIndex === target) {
				d.draftFlow.currentStepIndex = index;
			}
			d.draftFlow.history = d.draftFlow.history.map((h) => {
				if (h.stepIndex === index) return { ...h, stepIndex: target };
				if (h.stepIndex === target) return { ...h, stepIndex: index };
				return h;
			});
		});
	}

	function historyMapNameForStep(stepIdx: number): string | null {
		const entry = sync.state.draftFlow.history.find((h) => h.stepIndex === stepIdx);
		if (!entry) return null;
		return sync.state.maps.find((m) => m.id === entry.mapId)?.songName ?? null;
	}

	// === DIFFICULTY & MODIFIERS ===
	function setMapDifficulty(mapId: string, difficulty: PoolMap['difficulty']) {
		sync.update((d) => {
			const map = d.maps.find((m) => m.id === mapId);
			if (!map) return;
			map.difficulty = difficulty;
			if (d.mapEnd.currentResult.mapId === mapId) {
				d.mapEnd.currentResult.difficulty = difficulty;
			}
		});
	}

	function toggleMapModifier(mapId: string, code: string) {
		sync.update((d) => {
			const map = d.maps.find((m) => m.id === mapId);
			if (!map) return;
			map.modifiers = toggleModifierList(map.modifiers, code);
			if (d.mapEnd.currentResult.mapId === mapId) {
				d.mapEnd.currentResult.modifiers = [...map.modifiers];
			}
		});
	}

	function clearMapModifiers(mapId: string) {
		sync.update((d) => {
			const map = d.maps.find((m) => m.id === mapId);
			if (!map) return;
			map.modifiers = [];
			if (d.mapEnd.currentResult.mapId === mapId) {
				d.mapEnd.currentResult.modifiers = [];
			}
		});
	}

	// === MANUAL OVERRIDE ACTIONS ===
	function toggleProtect(mapId: string, slot: PlayerSlot) {
		let announcedMap: PoolMap | null = null;
		let announcedSlot: PlayerSlot | null = null;
		sync.update((d) => {
			const map = d.maps.find((m) => m.id === mapId);
			if (!map) return;
			if (map.protectedBy === slot) {
				map.protectedBy = null;
				d.draftFlow.manualProtectsDone = false;
			} else {
				map.protectedBy = slot;
				announcedMap = { ...map };
				announcedSlot = slot;
				// Protecting a banned map clears the ban
				if (map.status === 'banned') {
					map.status = 'available';
					map.actionedBy = null;
				}
			}
			d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
			d.lastDraftEvent = {
				seq: (d.lastDraftEvent?.seq ?? 0) + 1,
				mapId,
				kind: 'protect',
				by: map.protectedBy
			};
		});
		if (announcedSlot && announcedMap) {
			announceDiscordProtect(announcedSlot, announcedMap);
		}
	}

	function reindexPickedMaps(maps: PoolMap[]) {
		const picked = maps
			.filter((m) => m.status === 'picked')
			.sort((a, b) => (a.pickOrder ?? 999) - (b.pickOrder ?? 999));
		picked.forEach((m, i) => {
			m.pickOrder = i + 1;
		});
	}

	function setMapPick(mapId: string, slot: PlayerSlot) {
		sync.update((d) => {
			const map = d.maps.find((m) => m.id === mapId);
			if (!map) return;
			const maxOrder = d.maps.reduce((acc, m) => Math.max(acc, m.pickOrder ?? 0), 0);
			if (map.status !== 'picked') {
				map.pickOrder = maxOrder + 1;
			}
			map.status = 'picked';
			map.actionedBy = slot;
			reindexPickedMaps(d.maps);
			if (d.activeMapId !== map.id) {
				d.gameplay.p1Telemetry = emptyTelemetry();
				d.gameplay.p2Telemetry = emptyTelemetry();
			}
			d.activeMapId = map.id;
			d.preview.mapId = map.id;
			d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
			d.draftFlow.awaitingMapPlay = true;
			d.lastDraftEvent = {
				seq: (d.lastDraftEvent?.seq ?? 0) + 1,
				mapId,
				kind: 'pick',
				by: slot
			};
		});
		endMapId = mapId;
	}

	function setMapBan(mapId: string, slot: PlayerSlot) {
		sync.update((d) => {
			const map = d.maps.find((m) => m.id === mapId);
			if (!map) return;
			map.status = 'banned';
			map.actionedBy = slot;
			map.pickOrder = null;
			map.protectedBy = null;
			reindexPickedMaps(d.maps);
			d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
			d.draftFlow.awaitingMapPlay = false;
			d.lastDraftEvent = {
				seq: (d.lastDraftEvent?.seq ?? 0) + 1,
				mapId,
				kind: 'ban',
				by: slot
			};
		});
	}

	function setMapTiebreaker(mapId: string) {
		sync.update((d) => {
			for (const m of d.maps) {
				if (m.status === 'tiebreaker') {
					m.status = 'available';
					m.actionedBy = null;
				}
			}
			const map = d.maps.find((m) => m.id === mapId);
			if (!map) return;
			map.status = 'tiebreaker';
			map.actionedBy = null;
			map.pickOrder = null;
			reindexPickedMaps(d.maps);
			if (d.activeMapId !== map.id) {
				d.gameplay.p1Telemetry = emptyTelemetry();
				d.gameplay.p2Telemetry = emptyTelemetry();
			}
			d.activeMapId = map.id;
			d.preview.mapId = map.id;
			d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
			d.draftFlow.awaitingMapPlay = false;
			d.lastDraftEvent = {
				seq: (d.lastDraftEvent?.seq ?? 0) + 1,
				mapId,
				kind: 'tb',
				by: null
			};
		});
		endMapId = mapId;
	}

	function clearMapDraft(mapId: string) {
		sync.update((d) => {
			const map = d.maps.find((m) => m.id === mapId);
			if (!map) return;
			map.status = 'available';
			map.actionedBy = null;
			map.pickOrder = null;
			map.protectedBy = null;
			map.winner = null;
			d.draftFlow.manualProtectsDone = false;
			d.draftFlow.awaitingMapPlay = false;
			reindexPickedMaps(d.maps);
			d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
			d.lastDraftEvent = {
				seq: (d.lastDraftEvent?.seq ?? 0) + 1,
				mapId,
				kind: 'clear',
				by: null
			};
		});
	}

	function resetDraftOnly() {
		sync.update((d) => {
			for (const m of d.maps) {
				m.status = 'available';
				m.actionedBy = null;
				m.pickOrder = null;
				m.protectedBy = null;
				m.winner = null;
			}
			d.draftFlow.currentStepIndex = 0;
			d.draftFlow.bkMapActionCount = 0;
			d.draftFlow.manualProtectsDone = false;
			d.draftFlow.awaitingMapPlay = false;
			d.draftFlow.history = [];
			d.lastDraftEvent = null;
		});
		notify('Map draft reset to Step 1');
	}

	function reloadQualifiersPool() {
		sync.update((d) => {
			d.poolName = 'BSSC QUALIFIERS';
			d.poolAuthor = 'snowwisslow';
			d.maps = QUALIFIERS_MAPS.map((m) => ({ ...m }));
			d.activeMapId = d.maps[0]?.id ?? null;
			d.preview.mapId = d.maps[0]?.id ?? null;
			d.draftFlow.currentStepIndex = 0;
			d.draftFlow.bkMapActionCount = 0;
			d.draftFlow.manualProtectsDone = false;
			d.draftFlow.awaitingMapPlay = false;
			d.draftFlow.history = [];
			d.lastDraftEvent = null;
			d.gameplay.p1Telemetry = emptyTelemetry();
			d.gameplay.p2Telemetry = emptyTelemetry();
		});
		endMapId = QUALIFIERS_MAPS[0]?.id ?? '';
		notify('Reloaded BSSC Qualifiers pool');
	}

	async function handleBplistUpload(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		uploadingPool = true;
		try {
			const text = await file.text();
			const pl = JSON.parse(text);
			const rawSongs: any[] = Array.isArray(pl.songs) ? pl.songs : [];
			if (rawSongs.length === 0) {
				notify('Playlist contains no songs');
				return;
			}

			const enriched: PoolMap[] = new Array(rawSongs.length);
			const metas: any[] = new Array(rawSongs.length).fill(null);

			// Extract 40-hex hash from s.hash or s.levelid / s.levelId
			const songHashes = rawSongs.map((s) => {
				const rawHash = String(s.hash ?? '').trim();
				if (/^[a-fA-F0-9]{40}$/.test(rawHash)) return rawHash.toUpperCase();
				const rawLevelId = String(s.levelid ?? s.levelId ?? '').trim();
				const stripped = rawLevelId.replace(/^custom_level_/i, '');
				return /^[a-fA-F0-9]{40}$/.test(stripped) ? stripped.toUpperCase() : '';
			});

			// Fetch BeatSaver metadata with bounded concurrency (4 workers) + 6s timeout
			let cursor = 0;
			const workerCount = Math.min(4, rawSongs.length);
			await Promise.all(
				Array.from({ length: workerCount }, async () => {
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
								// Use fallback metadata from .bplist
							}
						}
					}
				})
			);

			const usedIds = new Set<string>();
			for (let i = 0; i < rawSongs.length; i++) {
				const s = rawSongs[i];
				const hash = songHashes[i];
				const meta = metas[i];
				const reqDiff = s.difficulties?.[0] ?? { characteristic: 'Standard', name: 'ExpertPlus' };
				const targetChar = String(reqDiff.characteristic ?? 'Standard').toLowerCase();
				const targetDiff = normalizeDiff(reqDiff.name);
				const ver =
					meta?.versions?.find((v: any) => String(v.hash).toUpperCase() === hash) ??
					meta?.versions?.[0];
				const diff =
					ver?.diffs?.find(
						(d: any) =>
							String(d.characteristic ?? '').toLowerCase() === targetChar &&
							normalizeDiff(d.difficulty) === targetDiff
					) ??
					ver?.diffs?.find((d: any) => normalizeDiff(d.difficulty) === targetDiff) ??
					ver?.diffs?.[0];

				const characteristic = String(
					diff?.characteristic ?? reqDiff.characteristic ?? 'Standard'
				);
				const diffName = normalizeDiff(diff?.difficulty ?? reqDiff.name ?? 'ExpertPlus');

				let mapId = hash || `${s.songName || 'map'}-${i}`;
				if (usedIds.has(mapId)) {
					mapId = `${mapId}-${characteristic}-${diffName}`;
					let suffix = 2;
					while (usedIds.has(mapId)) {
						mapId = `${hash || 'map'}-${characteristic}-${diffName}-${suffix++}`;
					}
				}
				usedIds.add(mapId);

				const fallbackKey = String(s.key ?? '').trim();
				enriched[i] = {
					id: mapId,
					hash,
					key: String(meta?.id ?? (fallbackKey || '—')),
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
			}

			sync.update((d) => {
				d.poolName = pl.playlistTitle || file.name.replace(/\.bplist$/i, '');
				d.poolAuthor = pl.playlistAuthor || 'BSSC';
				d.maps = enriched;
				d.activeMapId = enriched[0]?.id ?? null;
				d.preview.mapId = enriched[0]?.id ?? null;
				d.draftFlow.currentStepIndex = 0;
				d.draftFlow.bkMapActionCount = 0;
				d.draftFlow.manualProtectsDone = false;
				d.draftFlow.awaitingMapPlay = false;
				d.draftFlow.history = [];
				d.lastDraftEvent = null;
				d.gameplay.p1Telemetry = emptyTelemetry();
				d.gameplay.p2Telemetry = emptyTelemetry();
			});
			endMapId = enriched[0]?.id ?? '';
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
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
	}

	function formatLocalMatchTime(ms: number | null | undefined): string {
		if (!ms || !Number.isFinite(ms)) return '';
		const d = new Date(ms);
		const now = new Date();
		const sameDay =
			d.getFullYear() === now.getFullYear() &&
			d.getMonth() === now.getMonth() &&
			d.getDate() === now.getDate();
		if (sameDay) {
			return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
		}
		return d.toLocaleString([], {
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
	}

	function setCountdownDuration(totalSec: number, autoStart = false) {
		const safeSec = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0));
		cdMinutes = Math.floor(safeSec / 60);
		cdSeconds = safeSec % 60;
		sync.update((d) => {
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
		sync.update((d) => {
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

	function setCountdownUntilInput() {
		if (!cdTargetInput) {
			notify('Pick a target date & time first');
			return;
		}
		const targetMs = Date.parse(cdTargetInput);
		setCountdownUntil(targetMs);
	}

	function toggleCountdown() {
		sync.update((d) => {
			const cd = d.waiting.countdown;
			if (cd.running && cd.targetTimeMs) {
				cd.remainingSeconds = Math.max(0, Math.ceil((cd.targetTimeMs - Date.now()) / 1000));
				cd.running = false;
				cd.startedAtMs = null;
				cd.targetTimeMs = null;
			} else if (cd.running && cd.startedAtMs) {
				const elapsed = Math.max(0, Math.floor((Date.now() - cd.startedAtMs) / 1000));
				cd.remainingSeconds = Math.max(0, cd.remainingSeconds - elapsed);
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
	function buildPlayedResult(): PlayedMapResult {
		const map =
			sync.state.maps.find((m) => m.id === endMapId) ??
			sync.state.maps.find((m) => m.id === sync.state.activeMapId) ??
			sync.state.maps[0];

		const p1Acc = Number(endP1Acc) || 0;
		const p2Acc = Number(endP2Acc) || 0;
		const p1Score = Math.round(Number(endP1Score) || 0);
		const p2Score = Math.round(Number(endP2Score) || 0);

		let winner: PlayedMapResult['winner'] = null;
		if (endWinnerMode === 'auto') {
			if (p1Score > p2Score) winner = 'p1';
			else if (p2Score > p1Score) winner = 'p2';
			else if (p1Acc > p2Acc) winner = 'p1';
			else if (p2Acc > p1Acc) winner = 'p2';
			else winner = 'draw';
		} else {
			winner = endWinnerMode;
		}

		const pickedBy =
			map?.status === 'tiebreaker'
				? 'tb'
				: map?.status === 'picked'
					? map.actionedBy
					: null;

		return {
			mapId: map?.id ?? 'custom',
			mapName: map?.songName ?? 'Unknown Map',
			songAuthorName: map?.songAuthorName ?? '',
			levelAuthorName: map?.levelAuthorName ?? '',
			difficulty: map?.difficulty ?? 'ExpertPlus',
			modifiers: [...(map?.modifiers ?? [])],
			coverUrl: map?.coverUrl ?? DEFAULT_FALLBACK_AVATAR,
			key: map?.key ?? '—',
			pickedBy,
			p1: {
				accuracy: p1Acc,
				score: p1Score,
				misses: Math.max(0, Math.round(Number(endP1Misses) || 0)),
				badCuts: Math.max(0, Math.round(Number(endP1BadCuts) || 0)),
				fullCombo: endP1Fc
			},
			p2: {
				accuracy: p2Acc,
				score: p2Score,
				misses: Math.max(0, Math.round(Number(endP2Misses) || 0)),
				badCuts: Math.max(0, Math.round(Number(endP2BadCuts) || 0)),
				fullCombo: endP2Fc
			},
			winner
		};
	}

	function pushMapResult(opts: { addPoint: boolean; switchScene: boolean }) {
		const result = buildPlayedResult();
		sync.update((d) => {
			d.mapEnd.currentResult = result;
			d.mapEnd.revealSeq += 1;

			if (opts.addPoint) {
				d.mapEnd.history = [...d.mapEnd.history, result];
				const poolMap = d.maps.find((m) => m.id === result.mapId);
				if (poolMap && (result.winner === 'p1' || result.winner === 'p2')) {
					poolMap.winner = result.winner;
				}
				if (result.winner === 'p1') d.p1.score += 1;
				if (result.winner === 'p2') d.p2.score += 1;
			}

			if (opts.switchScene) {
				d.scene = 'mapend';
				d.sceneSeq += 1;
			}
		});
		notify(opts.addPoint ? 'Map result recorded & score updated' : 'Map End screen updated');
	}

	function removeHistoryEntry(idx: number) {
		sync.update((d) => {
			const [removed] = d.mapEnd.history.splice(idx, 1);
			if (!removed) return;

			if (removed.winner === 'p1') {
				d.p1.score = Math.max(0, d.p1.score - 1);
			} else if (removed.winner === 'p2') {
				d.p2.score = Math.max(0, d.p2.score - 1);
			}

			const poolMap = d.maps.find((m) => m.id === removed.mapId);
			if (poolMap) {
				const latestForMap = [...d.mapEnd.history]
					.reverse()
					.find((h) => h.mapId === removed.mapId);
				poolMap.winner =
					latestForMap && (latestForMap.winner === 'p1' || latestForMap.winner === 'p2')
						? latestForMap.winner
						: null;
			}

			if (d.mapEnd.history.length > 0) {
				d.mapEnd.currentResult = d.mapEnd.history[d.mapEnd.history.length - 1];
			}
		});
		notify('Removed map from series log & adjusted score');
	}

	function clearSeriesLog() {
		sync.update((d) => {
			for (const entry of d.mapEnd.history) {
				if (entry.winner === 'p1') d.p1.score = Math.max(0, d.p1.score - 1);
				else if (entry.winner === 'p2') d.p2.score = Math.max(0, d.p2.score - 1);
			}
			d.mapEnd.history = [];
			for (const m of d.maps) {
				m.winner = null;
			}
		});
		notify('Cleared series map history & adjusted score');
	}

	// === BEATKHANA! ACTIONS ===
	// === BEATKHANA! CREDENTIALS & OAUTH 2.0 (PKCE) ===
	const bkRedirectUri = $derived(browser ? `${window.location.origin}/control` : '');

	function base64UrlEncode(bytes: Uint8Array): string {
		let bin = '';
		for (const b of bytes) bin += String.fromCharCode(b);
		return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
	}

	async function generatePkcePair(): Promise<{ verifier: string; challenge: string; state: string }> {
		const verifierBytes = new Uint8Array(32);
		crypto.getRandomValues(verifierBytes);
		const verifier = base64UrlEncode(verifierBytes);

		const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
		const challenge = base64UrlEncode(new Uint8Array(digest));

		const stateBytes = new Uint8Array(16);
		crypto.getRandomValues(stateBytes);
		const state = base64UrlEncode(stateBytes);

		return { verifier, challenge, state };
	}

	async function saveBeatKhanaCredentials(
		silent = false,
		opts?: { clearToken?: boolean; clearClientSecret?: boolean }
	) {
		const snap = $state.snapshot(sync.state.beatkhana);
		if (browser) {
			try {
				const nonSecret = {
					...snap,
					authToken: '',
					refreshToken: '',
					oauthClientSecret: ''
				};
				localStorage.setItem(BK_CREDS_STORAGE_KEY, JSON.stringify(nonSecret));
			} catch {
				// Ignore storage errors
			}
		}
		savingBkCreds = true;
		try {
			const res = await fetch('/api/beatkhana/config', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					config: snap,
					clearToken: Boolean(opts?.clearToken),
					clearClientSecret: Boolean(opts?.clearClientSecret)
				})
			});
			if (res.ok) {
				const data = await res.json().catch(() => null);
				if (data?.config) {
					sync.update((d) => {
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
			savingBkCreds = false;
		}
	}

	async function startBeatKhanaOAuth() {
		const clientId = sync.state.beatkhana.oauthClientId.trim();
		if (!clientId) {
			notify('Enter your BeatKhana! OAuth Application Client ID first');
			return;
		}
		await saveBeatKhanaCredentials(true);

		const { verifier, challenge, state } = await generatePkcePair();
		sessionStorage.setItem(
			BK_PKCE_STORAGE_KEY,
			JSON.stringify({ verifier, state, redirectUri: bkRedirectUri })
		);

		const apiBase = (sync.state.beatkhana.apiUrl || 'https://api.beatkhana.com/api').replace(
			/\/$/,
			''
		);
		const scopes = sync.state.beatkhana.oauthScopes.trim() || 'ws:read rest:read tournamentassistant';
		const authUrl = new URL(`${apiBase}/oauth/authorize`);
		authUrl.searchParams.set('response_type', 'code');
		authUrl.searchParams.set('client_id', clientId);
		authUrl.searchParams.set('redirect_uri', bkRedirectUri);
		authUrl.searchParams.set('scope', scopes);
		authUrl.searchParams.set('state', state);
		authUrl.searchParams.set('code_challenge', challenge);
		authUrl.searchParams.set('code_challenge_method', 'S256');

		window.location.href = authUrl.toString();
	}

	async function refreshBeatKhanaToken() {
		const cfg = sync.state.beatkhana;
		if ((!cfg.refreshToken && !cfg.hasRefreshToken) || !cfg.oauthClientId) {
			notify('Refresh requires an OAuth Client ID and saved refresh token');
			return;
		}
		try {
			const res = await fetch('/api/beatkhana/auth', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					grantType: 'refresh_token',
					apiUrl: cfg.apiUrl,
					clientId: cfg.oauthClientId,
					clientSecret: cfg.oauthClientSecret,
					refreshToken: cfg.refreshToken
				})
			});
			const data = await res.json();
			if (!res.ok || !data?.accessToken) {
				notify(data?.error ?? 'Token refresh failed');
				return;
			}
			sync.update((d) => {
				d.beatkhana.authToken = String(data.accessToken);
				d.beatkhana.hasAuthToken = true;
				if (data.hasRefreshToken !== undefined) {
					d.beatkhana.hasRefreshToken = Boolean(data.hasRefreshToken);
				}
			});
			await saveBeatKhanaCredentials(true);
			notify('Refreshed BeatKhana! access token & saved');
			if (sync.state.beatkhana.enabled) {
				bkBridge.connect($state.snapshot(sync.state.beatkhana));
			}
		} catch {
			notify('BeatKhana! token refresh request failed');
		}
	}

	async function toggleBeatKhanaLive(enable: boolean) {
		sync.update((d) => {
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
			sync.update((d) => {
				d.beatkhana.enabled = true;
			});
		}
		await saveBeatKhanaCredentials(true);
		bkBridge.connect($state.snapshot(sync.state.beatkhana));
		notify('Reconnecting BeatKhana! WebSocket & TA...');
	}

	async function fetchBeatKhanaUpcoming() {
		const slug = sync.state.beatkhana.tournamentSlug.trim();
		if (!slug) {
			notify('Enter a BeatKhana! Tournament Slug first');
			return;
		}
		loadingUpcoming = true;
		try {
			const token = sync.state.beatkhana.authToken.trim();
			const authHeader = token
				? token.startsWith('Bearer ')
					? token
					: `Bearer ${token}`
				: undefined;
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
				sync.update((d) => {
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
			loadingUpcoming = false;
		}
	}

	function loadUpcomingMatchIntoWaiting(match: any) {
		const { side1, side2 } = resolveMatchSides(match);
		const t1 = side1?.team;
		const t2 = side2?.team;
		if (!t1 || !t2) return;
		const p1Name = dName(t1);
		const p2Name = dName(t2);
		const scheduledMs = parseMatchStartTimeMs(match?.scheduledTime ?? match?.startTime ?? null);
		sync.update((d) => {
			d.waiting.countdown.scheduledMatchTimeMs = scheduledMs;
			if (match.matchType || match.bracketName) {
				d.roundName = String(match.matchType || match.bracketName);
			}
			if (typeof match.maxScore === 'number' && match.maxScore > 0) {
				d.bestOf = match.maxScore * 2 - 1;
			}
			d.p1.name = p1Name;
			d.p1.avatarUrl =
				(t1.isSolo ? t1.captain?.avatarUrl || t1.imageUrl : t1.imageUrl || t1.captain?.avatarUrl) ||
				DEFAULT_FALLBACK_AVATAR;
			d.p1.country = (
				t1.captain?.ssCountry ||
				t1.captain?.blCountry ||
				t1.captain?.country ||
				'XX'
			)
				.toString()
				.toUpperCase();
			d.p1.scoresaberId = side1?.platformId ?? '';
			d.p1.platformIds = side1?.platformIds ?? [];
			d.p1.source = side1?.platformSource ?? 'scoresaber';
			d.p1.seed = typeof t1.seed === 'number' ? t1.seed : 1;
			d.p1.score = side1?.points ?? 0;
			d.p1.globalRank = 0;
			d.p1.countryRank = 0;
			d.p1.pp = 0;

			d.p2.name = p2Name;
			d.p2.avatarUrl =
				(t2.isSolo ? t2.captain?.avatarUrl || t2.imageUrl : t2.imageUrl || t2.captain?.avatarUrl) ||
				DEFAULT_FALLBACK_AVATAR;
			d.p2.country = (
				t2.captain?.ssCountry ||
				t2.captain?.blCountry ||
				t2.captain?.country ||
				'XX'
			)
				.toString()
				.toUpperCase();
			d.p2.scoresaberId = side2?.platformId ?? '';
			d.p2.platformIds = side2?.platformIds ?? [];
			d.p2.source = side2?.platformSource ?? 'scoresaber';
			d.p2.seed = typeof t2.seed === 'number' ? t2.seed : 2;
			d.p2.score = side2?.points ?? 0;
			d.p2.globalRank = 0;
			d.p2.countryRank = 0;
			d.p2.pp = 0;

			d.gameplay.p1Telemetry = emptyTelemetry();
			d.gameplay.p2Telemetry = emptyTelemetry();
		});
		if (side1?.platformId || t1) enrichPlayerStats('p1', side1?.platformId || p1Name, p1Name);
		if (side2?.platformId || t2) enrichPlayerStats('p2', side2?.platformId || p2Name, p2Name);
		notify(`Loaded ${p1Name} vs ${p2Name} into Waiting screen`);
	}

	function dName(team: any): string {
		const inner = team?.team ?? team;
		return inner?.isSolo
			? inner?.captain?.preferredName || inner?.captain?.username || inner?.name || 'TBD'
			: inner?.name || 'TBD';
	}

	function upcomingMatchLabel(match: any): string {
		const { side1, side2 } = resolveMatchSides(match);
		return `${dName(side1?.team)} vs ${dName(side2?.team)}`;
	}

	async function waitForInitialSync(timeoutMs = 2500): Promise<void> {
		if (sync.synced) return;
		await new Promise<void>((resolve) => {
			const start = performance.now();
			const check = setInterval(() => {
				if (sync.synced || performance.now() - start >= timeoutMs) {
					clearInterval(check);
					resolve();
				}
			}, 15);
		});
	}

	async function hydrateBeatKhanaCredentialsAndOAuth() {
		// 1. Load persisted BeatKhana credentials (server beatkhana.config.json -> localStorage -> .env)
		const [diskRes] = await Promise.all([
			fetch('/api/beatkhana/config').catch(() => null),
			waitForInitialSync()
		]);

		let diskCfg: Record<string, any> | null = null;
		try {
			if (diskRes && diskRes.ok) {
				const data = await diskRes.json();
				if (data?.found && data.config) diskCfg = data.config;
			}
		} catch {
			// Ignore disk config fetch error
		}

		let localCfg: Record<string, any> | null = null;
		try {
			const raw = localStorage.getItem(BK_CREDS_STORAGE_KEY);
			if (raw) localCfg = JSON.parse(raw);
		} catch {
			// Ignore localStorage parse error
		}

		sync.update((d) => {
			const pick = (key: string, envVal?: string) => {
				const fromDisk = diskCfg?.[key];
				const fromLocal = localCfg?.[key];
				if (typeof fromDisk === 'string' && fromDisk.length > 0) return fromDisk;
				if (typeof fromLocal === 'string' && fromLocal.length > 0) return fromLocal;
				if (envVal) return envVal;
				return (d.beatkhana as any)[key] ?? '';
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
			d.beatkhana.taHost = pick('taHost', env.PUBLIC_TA_SERVER_HOST) || 'server.tournamentassistant.net';
			d.beatkhana.taPort = pick('taPort', env.PUBLIC_TA_SERVER_PORT) || '8676';
			d.beatkhana.authToken = pick('authToken');
			d.beatkhana.refreshToken = pick('refreshToken');
			d.beatkhana.hasAuthToken = Boolean(d.beatkhana.authToken || diskCfg?.hasAuthToken);
			d.beatkhana.hasRefreshToken = Boolean(diskCfg?.hasRefreshToken || d.beatkhana.refreshToken);
			d.beatkhana.hasClientSecret = Boolean(
				diskCfg?.hasClientSecret || d.beatkhana.oauthClientSecret
			);
		});

		// 2. Handle BeatKhana! OAuth 2.0 Authorization Code callback (?code=...&state=...)
		const search = new URLSearchParams(window.location.search);
		const oauthCode = search.get('code');
		const oauthState = search.get('state');
		const oauthError = search.get('error');

		if (oauthError) {
			activeTab = 'beatkhana';
			const desc = search.get('error_description') || oauthError;
			window.history.replaceState(null, '', window.location.pathname);
			notify(`BeatKhana! OAuth error: ${desc}`);
			return;
		}

		if (oauthCode) {
			activeTab = 'beatkhana';
			window.history.replaceState(null, '', window.location.pathname);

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

			try {
				const cfg = sync.state.beatkhana;
				const res = await fetch('/api/beatkhana/auth', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						grantType: 'authorization_code',
						code: oauthCode,
						redirectUri: pkce?.redirectUri || `${window.location.origin}/control`,
						codeVerifier: pkce?.verifier || '',
						clientId: cfg.oauthClientId,
						clientSecret: cfg.oauthClientSecret,
						apiUrl: cfg.apiUrl
					})
				});
				const data = await res.json();
				if (res.ok && data?.accessToken) {
					sync.update((d) => {
						d.beatkhana.authToken = String(data.accessToken);
						d.beatkhana.hasAuthToken = true;
						if (data.hasRefreshToken !== undefined) {
							d.beatkhana.hasRefreshToken = Boolean(data.hasRefreshToken);
						}
					});
					await saveBeatKhanaCredentials(true);
					notify('Signed in with BeatKhana! & saved token');
					if (sync.state.beatkhana.enabled) {
						bkBridge.connect($state.snapshot(sync.state.beatkhana));
					}
				} else {
					notify(data?.error ?? 'BeatKhana! OAuth code exchange failed');
				}
			} catch {
				notify('Failed to exchange BeatKhana! authorization code');
			}
			return;
		}

		// 3. Auto-connect BeatKhana bridge if Live Mode is enabled (supports both authed overlay and public matchGuid)
		const bk = sync.state.beatkhana;
		const canConnect =
			(Boolean(bk.tournamentGuid && bk.overlayGuid) && Boolean(bk.authToken)) ||
			Boolean(bk.matchGuid);
		if (bk.enabled && canConnect) {
			bkBridge.connect($state.snapshot(bk));
		}
	}

	// Discord Protect Announcer config state
	let discordEnabled = $state(false);
	let discordChannelId = $state('');
	let discordBotTokenInput = $state('');
	let discordHasToken = $state(false);
	let discordTokenMasked = $state('');
	let discordChannelStatus = $state<{ ok: boolean; channelName: string | null; error: string | null } | null>(null);
	let savingDiscordCreds = $state(false);

	// Official Spotify API config & OAuth state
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

	const CORNER_POSITIONS: { id: CornerPosition; label: string }[] = [
		{ id: 'top-left', label: 'Top-Left' },
		{ id: 'top-center', label: 'Top-Center' },
		{ id: 'top-right', label: 'Top-Right' },
		{ id: 'bottom-left', label: 'Bottom-Left' },
		{ id: 'bottom-center', label: 'Bottom-Center' },
		{ id: 'bottom-right', label: 'Bottom-Right' }
	];

	type CornerTarget = 'casters' | 'spotify';

	function getCornerDefaultPos(target: CornerTarget): CornerPosition {
		return target === 'spotify' ? 'bottom-right' : 'bottom-left';
	}

	function resolveTargetCornerLayout(target: CornerTarget, sceneId: SceneId) {
		return target === 'spotify'
			? resolveSpotifyCornerLayout(sync.state.spotify, sceneId)
			: resolveCornerLayout(sync.state.casters, sceneId);
	}

	function toggleCornerOverlayScene(target: CornerTarget, sceneId: SceneId) {
		sync.update((d) => {
			const cur = d[target].cornerScenes ?? [];
			d[target].cornerScenes = cur.includes(sceneId)
				? cur.filter((s) => s !== sceneId)
				: [...cur, sceneId];
		});
	}

	function setCornerOverlayPosition(
		target: CornerTarget,
		sceneId: SceneId,
		position: CornerPosition
	) {
		const nextLayout =
			target === 'spotify'
				? getDefaultSpotifyCornerLayout(sceneId, position)
				: getDefaultCornerLayout(sceneId, position);
		sync.update((d) => {
			d[target].cornerLayouts = { ...(d[target].cornerLayouts ?? {}), [sceneId]: nextLayout };
		});
	}

	function setCornerOverlayOffset(
		target: CornerTarget,
		sceneId: SceneId,
		axis: 'offsetX' | 'offsetY',
		rawValue: string
	) {
		const parsed = Number.parseInt(rawValue, 10);
		if (Number.isNaN(parsed)) return;
		const clamped =
			axis === 'offsetX'
				? Math.max(-960, Math.min(1920, parsed))
				: Math.max(-540, Math.min(1080, parsed));
		sync.update((d) => {
			const current =
				target === 'spotify'
					? resolveSpotifyCornerLayout(d.spotify, sceneId)
					: resolveCornerLayout(d.casters, sceneId);
			d[target].cornerLayouts = {
				...(d[target].cornerLayouts ?? {}),
				[sceneId]: { ...current, [axis]: clamped }
			};
		});
	}

	function resetCornerOverlayScene(target: CornerTarget, sceneId: SceneId) {
		setCornerOverlayPosition(target, sceneId, getCornerDefaultPos(target));
	}

	function resetAllCornerOverlayLayouts(target: CornerTarget) {
		const pos = getCornerDefaultPos(target);
		sync.update((d) => {
			d[target].cornerPosition = pos;
			d[target].cornerLayouts =
				target === 'spotify'
					? createDefaultSpotifyCornerLayouts(pos)
					: createDefaultCornerLayouts(pos);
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
			spotifyRedirectUri =
				String(data.config.redirectUri ?? '').trim() || spotifySuggestedRedirectUri;
		}
		if (data?.live) {
			sync.setSpotifyLive(data.live);
		}
	}

	async function loadSpotifyConfig() {
		try {
			const res = await fetch('/api/spotify/config');
			if (!res.ok) return;
			const data = await res.json();
			applySpotifyConfigResponse(data);
		} catch {
			// Best-effort
		}
	}

	async function saveSpotifyConfig(action: 'save' | 'poll' | 'disconnect' = 'save') {
		savingSpotify = true;
		try {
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
			const res = await fetch('/api/spotify/config', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});
			const data = await res.json();
			if (!res.ok) {
				notify(data?.error ?? 'Failed to update Spotify configuration');
				return;
			}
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
		} catch {
			notify('Failed to reach /api/spotify/config');
		} finally {
			savingSpotify = false;
		}
	}

	async function connectSpotifyAccount() {
		connectingSpotify = true;
		try {
			const res = await fetch('/api/spotify/auth', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					action: 'start',
					clientId: spotifyClientId.trim(),
					clientSecret: spotifyClientSecretInput.trim() || undefined,
					redirectUri: spotifyRedirectUri.trim()
				})
			});
			const data = await res.json();
			if (!res.ok || !data?.authorizeUrl) {
				notify(data?.error ?? 'Failed to start Spotify OAuth');
				return;
			}
			spotifyClientSecretInput = '';
			window.location.href = data.authorizeUrl;
		} catch {
			notify('Failed to reach /api/spotify/auth');
		} finally {
			connectingSpotify = false;
		}
	}

	async function submitManualSpotifyCode() {
		if (!manualSpotifyCode.trim()) return;
		connectingSpotify = true;
		try {
			const res = await fetch('/api/spotify/auth', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					action: 'exchange_code',
					codeOrUrl: manualSpotifyCode.trim(),
					redirectUri: spotifyRedirectUri.trim()
				})
			});
			const data = await res.json();
			if (!res.ok) {
				notify(data?.error ?? 'Failed to exchange Spotify code');
				return;
			}
			applySpotifyConfigResponse(data);
			manualSpotifyCode = '';
			showSpotifyManual = false;
			notify('Spotify account connected');
		} catch {
			notify('Failed to exchange Spotify code');
		} finally {
			connectingSpotify = false;
		}
	}

	async function copySpotifyRedirectUri() {
		const target = spotifyRedirectUri.trim() || spotifySuggestedRedirectUri;
		if (!target || !browser) return;
		try {
			await navigator.clipboard.writeText(target);
			notify('Copied Spotify Redirect URI');
		} catch {
			notify('Could not copy Redirect URI automatically');
		}
	}

	async function loadDiscordConfig(verify = false) {
		try {
			const res = await fetch(`/api/discord/config${verify ? '?verify=1' : ''}`);
			if (!res.ok) return;
			const data = await res.json();
			if (data?.config) {
				discordEnabled = Boolean(data.config.enabled);
				discordChannelId = String(data.config.announceChannelId ?? '');
				discordHasToken = Boolean(data.config.hasToken);
				discordTokenMasked = String(data.config.tokenMasked ?? '');
			}
			if (data?.channelCheck) {
				discordChannelStatus = data.channelCheck;
			}
		} catch {
			// Best-effort
		}
	}

	async function saveDiscordConfig(action: 'save' | 'verify' = 'save') {
		savingDiscordCreds = true;
		try {
			const payload =
				action === 'save'
					? {
							action: 'save',
							enabled: discordEnabled,
							announceChannelId: discordChannelId.trim(),
							botToken: discordBotTokenInput.trim()
						}
					: { action: 'verify' };
			const res = await fetch('/api/discord/config', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});
			const data = await res.json();
			if (!res.ok) {
				notify(data?.error ?? 'Failed to update Discord protect bot');
				return;
			}
			if (data?.config) {
				discordEnabled = Boolean(data.config.enabled);
				discordChannelId = String(data.config.announceChannelId ?? '');
				discordHasToken = Boolean(data.config.hasToken);
				discordTokenMasked = String(data.config.tokenMasked ?? '');
			}
			if (data?.channelCheck) {
				discordChannelStatus = data.channelCheck;
			}
			discordBotTokenInput = '';
			if (action === 'verify') {
				notify(
					data?.channelCheck?.ok
						? `Verified Discord channel #${data.channelCheck.channelName}`
						: data?.channelCheck?.error ?? 'Channel check failed'
				);
			} else {
				notify('Saved discord.config.json');
			}
		} catch {
			notify('Failed to reach /api/discord/config');
		} finally {
			savingDiscordCreds = false;
		}
	}

	async function announceDiscordProtect(slot: PlayerSlot | null, map: PoolMap) {
		if (!discordEnabled) return;
		const resolvedSlot: PlayerSlot = slot === 'p2' ? 'p2' : 'p1';
		const playerName = resolvedSlot === 'p2' ? sync.state.p2.name : sync.state.p1.name;
		try {
			const res = await fetch('/api/discord/protect', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					slot: resolvedSlot,
					playerName,
					mapName: map.songName,
					mapCode: map.key
				})
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok || data?.error) {
				notify(data?.error ?? 'Failed to post protect message to Discord');
			}
		} catch {
			// Non-blocking
		}
	}

	function triggerSideSelectAnimation(winnerSlot: PlayerSlot = 'p1') {
		const rolls = sync.discordRolls;
		const p1Roll = rolls.p1Roll?.value ?? null;
		const p2Roll = rolls.p2Roll?.value ?? null;
		const rollWinnerSlot: PlayerSlot | null =
			p1Roll !== null && p2Roll !== null && p1Roll !== p2Roll
				? p1Roll > p2Roll
					? 'p1'
					: 'p2'
				: null;
		const rollWinnerName =
			rollWinnerSlot === 'p1'
				? sync.state.p1.name
				: rollWinnerSlot === 'p2'
					? sync.state.p2.name
					: null;
		const rollWinnerChose = rollWinnerSlot
			? rollWinnerSlot === winnerSlot
				? 'team1'
				: 'team2'
			: null;

		sync.update((d) => {
			d.lastSideSelectEvent = {
				seq: (d.lastSideSelectEvent?.seq ?? 0) + 1,
				winnerSlot,
				p1Name: d.p1.name,
				p1Avatar: d.p1.avatarUrl,
				p2Name: d.p2.name,
				p2Avatar: d.p2.avatarUrl,
				roundName: d.roundName,
				p1Roll,
				p2Roll,
				rollWinnerSlot,
				rollWinnerName,
				rollWinnerChose
			};
		});
		notify(
			`Triggered Team 1 Side Selection (${winnerSlot === 'p1' ? sync.state.p1.name : sync.state.p2.name})`
		);
	}

	async function postDiscordRollAction(payload: Record<string, unknown>) {
		try {
			const res = await fetch('/api/discord/rolls', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});
			const data = await res.json();
			if (res.ok && data?.rolls) {
				sync.setDiscordRolls(data.rolls);
			} else if (data?.error) {
				notify(data.error);
			}
		} catch {
			notify('Failed to reach /api/discord/rolls');
		}
	}

	function toggleExcludeCaster(userId: string) {
		sync.update((d) => {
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
		sync.update((d) => {
			d.casters.excludedUserIds = (d.casters.excludedUserIds ?? []).filter((id) => id !== userId);
			if (slot === 1) {
				if (d.casters.slot2UserId === userId) d.casters.slot2UserId = d.casters.slot1UserId;
				d.casters.slot1UserId = d.casters.slot1UserId === userId ? null : userId;
			} else {
				if (d.casters.slot1UserId === userId) d.casters.slot1UserId = d.casters.slot2UserId;
				d.casters.slot2UserId = d.casters.slot2UserId === userId ? null : userId;
			}
		});
	}

	onMount(() => {
		sync.connect();
		refreshPreviews();
		hydrateBeatKhanaCredentialsAndOAuth();
		loadDiscordConfig();
		loadSpotifyConfig();

		if (browser) {
			const params = new URLSearchParams(window.location.search);
			const tabParam = params.get('tab');
			const spotifyOk = params.get('spotify');
			const spotifyErr = params.get('spotify_error');
			if (tabParam === 'spotify') {
				activeTab = 'spotify';
			}
			if (spotifyOk === 'connected') {
				activeTab = 'spotify';
				notify('Spotify account connected');
			} else if (spotifyErr) {
				activeTab = 'spotify';
				notify(spotifyErr);
			}
			if (tabParam === 'spotify' || spotifyOk || spotifyErr) {
				window.history.replaceState({}, '', window.location.pathname);
			}
		}

		const onKey = (e: KeyboardEvent) => {
			if (!e.altKey || e.ctrlKey || e.metaKey) return;
			const target = e.target as HTMLElement | null;
			if (
				target &&
				(target.tagName === 'INPUT' ||
					target.tagName === 'TEXTAREA' ||
					target.tagName === 'SELECT' ||
					target.isContentEditable)
			) {
				return;
			}
			const match = SCENES.find((s) => e.code === `Digit${s.key}` || s.key === e.key);
			if (match) {
				e.preventDefault();
				sync.setScene(match.id);
			}
		};
		window.addEventListener('keydown', onKey);
		return () => {
			window.removeEventListener('keydown', onKey);
			if (toastTimer) clearTimeout(toastTimer);
			if (telemetryFlushTimer) clearTimeout(telemetryFlushTimer);
			bkBridge.disconnect();
			sync.destroy();
		};
	});
</script>

{#snippet cornerSceneList(target: CornerTarget, scenes: typeof SCENES)}
	<div class="corner-scene-list">
		{#each scenes as sc (sc.id)}
			{@const isShown = sync.state[target].cornerScenes.includes(sc.id)}
			{@const isLive = sync.state.scene === sc.id}
			{@const layout = resolveTargetCornerLayout(target, sc.id)}
			<div class="corner-scene-row" class:is-live={isLive} class:is-hidden={!isShown}>
				<button
					class="act-btn"
					class:selected={isShown}
					onclick={() => toggleCornerOverlayScene(target, sc.id)}
				>
					{isShown ? 'On' : 'Off'}
				</button>

				<div class="corner-scene-name">
					<strong>{sc.label}</strong>
					{#if isLive}
						<span class="mini-tag pick">Live</span>
					{/if}
				</div>

				<div class="corner-scene-controls">
					<select
						class="corner-select"
						aria-label={`${sc.label} ${target} anchor`}
						value={layout.position}
						onchange={(e) =>
							setCornerOverlayPosition(
								target,
								sc.id,
								(e.target as HTMLSelectElement).value as CornerPosition
							)}
					>
						{#each CORNER_POSITIONS as pos}
							<option value={pos.id}>{pos.label}</option>
						{/each}
					</select>

					<label class="corner-offset">
						<span>X</span>
						<input
							type="number"
							step="4"
							min="-960"
							max="1920"
							value={layout.offsetX}
							oninput={(e) =>
								setCornerOverlayOffset(
									target,
									sc.id,
									'offsetX',
									(e.target as HTMLInputElement).value
								)}
						/>
					</label>

					<label class="corner-offset">
						<span>Y</span>
						<input
							type="number"
							step="4"
							min="-540"
							max="1080"
							value={layout.offsetY}
							oninput={(e) =>
								setCornerOverlayOffset(
									target,
									sc.id,
									'offsetY',
									(e.target as HTMLInputElement).value
								)}
						/>
					</label>

					<button
						class="act-btn"
						onclick={() => resetCornerOverlayScene(target, sc.id)}
					>
						Reset
					</button>
				</div>
			</div>
		{/each}
	</div>
{/snippet}

<div class="desk">
	<!-- Top Operator Bar -->
	<header class="desk-header">
		<div class="desk-brand">
			<div class="brand-mark">
				<img src="/saba-mark-black.png" alt="BSSC" />
			</div>
			<div>
				<div class="brand-title display">BSSC Control Desk</div>
				<div class="brand-sub">Live Broadcast Operator</div>
			</div>
		</div>

		<div class="desk-actions">
			<div class="conn-pill" class:online={sync.connected}>
				<span class="conn-dot"></span>
				<span>{sync.connected ? 'WebSocket Live' : 'Reconnecting'}</span>
			</div>

			<button class="btn" onclick={copyOverlayUrl}>
				{copiedUrl ? 'Copied OBS URL' : 'Copy OBS URL'}
			</button>

			<a class="btn" href="/overlay" target="_blank" rel="noreferrer">Open /overlay</a>

			<button class="btn" onclick={() => (showLivePreview = !showLivePreview)}>
				{showLivePreview ? 'Hide Preview' : 'Show Preview'}
			</button>

			<button
				class="btn danger"
				onclick={() => {
					const savedBk = structuredClone($state.snapshot(sync.state.beatkhana));
					const savedCasters = structuredClone($state.snapshot(sync.state.casters));
					sync.resetAll((fresh) => {
						fresh.beatkhana = savedBk;
						fresh.casters = savedCasters;
					});
					endMapId = sync.state.activeMapId ?? sync.state.maps[0]?.id ?? '';
					notify('Reset match state (kept saved BeatKhana! credentials)');
				}}
			>
				Reset All
			</button>
		</div>
	</header>

	<!-- Scene Switcher & Transition Bar -->
	<section class="switcher-bar">
		<div class="scene-buttons">
			{#each SCENES as sc}
				<button
					class="scene-btn"
					class:active={sync.state.scene === sc.id}
					onclick={() => sync.setScene(sc.id)}
				>
					<span class="scene-key tabular">Alt+{sc.key}</span>
					<span class="scene-name display">{sc.label}</span>
				</button>
			{/each}
		</div>

		<div class="transition-controls">
			<label class="inline-field">
				<span>Transition</span>
				<select
					value={sync.state.transition}
					onchange={(e) => {
						const val = (e.target as HTMLSelectElement).value as TransitionStyle;
						sync.update((d) => {
							d.transition = val;
						});
					}}
				>
					<option value="stinger">Saba Stinger</option>
					<option value="shutter">Shutter Wipe</option>
					<option value="cut">Instant Cut</option>
				</select>
			</label>
			{#if breakRemainingSec > 0}
				<div class="live-break-pill tabular">
					<span class="lbp-dot"></span>
					<span class="lbp-text">
						BREAK {formatDuration(breakRemainingSec)} ({sync.state.breakTimeout.callerName})
					</span>
					<button class="btn danger small" disabled={breakBusy} onclick={endBreakTimeout}>
						End Break
					</button>
				</div>
			{/if}
			{#if sync.state.draftFlow.awaitingMapPlay}
				<button
					class="btn primary"
					onclick={markMapPlayed}
					title="Reveal the next draft step on the overlay after the picked map has been played"
				>
					Map Played
				</button>
			{/if}
			<button class="btn primary" onclick={() => sync.setScene(sync.state.scene)}>
				Replay Transition
			</button>
		</div>
	</section>

	<!-- Main Workspace -->
	<div class="workspace" class:with-preview={showLivePreview}>
		<div class="controls-column">
			<!-- Navigation Tabs -->
			<nav class="tab-bar">
				<button class:active={activeTab === 'draft'} onclick={() => (activeTab = 'draft')}>
					Map Pool &amp; Draft
				</button>
				<button class:active={activeTab === 'match'} onclick={() => (activeTab = 'match')}>
					Match &amp; Players
				</button>
				<button class:active={activeTab === 'waiting'} onclick={() => (activeTab = 'waiting')}>
					Waiting Screen
				</button>
				<button class:active={activeTab === 'preview'} onclick={() => (activeTab = 'preview')}>
					Map Preview (.mp4)
				</button>
				<button class:active={activeTab === 'mapend'} onclick={() => (activeTab = 'mapend')}>
					Map &amp; Match End
				</button>
				<button
					class:active={activeTab === 'beatkhana'}
					onclick={() => (activeTab = 'beatkhana')}
				>
					BeatKhana! {sync.state.beatkhana.enabled ? '(Live)' : ''}
				</button>
				<button
					class:active={activeTab === 'casters'}
					onclick={() => (activeTab = 'casters')}
				>
					Casters {sync.castersLive.members.length > 0 ? `(${sync.castersLive.members.length})` : ''}
				</button>
				<button
					class:active={activeTab === 'spotify'}
					onclick={() => (activeTab = 'spotify')}
				>
					Spotify {sync.spotifyLive.status === 'playing' ? '(Live)' : ''}
				</button>
			</nav>

			<!-- TAB 1: MAP POOL & PICKS / BANS / PROTECTS -->
			{#if activeTab === 'draft'}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">Map Pool &amp; Draft</h2>
							<p class="muted">Select a match flow and click maps in order — turns advance automatically.</p>
						</div>
						<div class="head-actions">
							<label class="btn file-btn">
								{uploadingPool ? 'Loading .bplist...' : 'Import .bplist'}
								<input type="file" accept=".bplist,.json" onchange={handleBplistUpload} hidden />
							</label>
							<button class="btn" onclick={reloadQualifiersPool}>Qualifiers Pool</button>
							<button
								class="btn"
								class:primary={Boolean(sync.state.draftFlow.awaitingMapPlay)}
								disabled={!sync.state.draftFlow.awaitingMapPlay}
								onclick={markMapPlayed}
								title="Reveal the next draft step on the overlay after the picked map has been played"
							>
								Map Played
							</button>
							<button
								class="btn"
								onclick={() => triggerSideSelectAnimation('p1')}
								title="Play the Team 1 side selection roulette animation on the overlay"
							>
								Team 1 Reveal
							</button>
							<button
								class="btn"
								disabled={sync.state.draftFlow.history.length === 0}
								onclick={undoLastFlowStep}
							>
								Undo Step
							</button>
							<button class="btn danger" onclick={resetDraftOnly}>Reset Draft</button>
						</div>
					</div>

					<!-- Dyno /roll d100 Tracker -->
					{#if sync.discordRolls.status !== 'disabled' || sync.discordRolls.p1Roll || sync.discordRolls.p2Roll || sync.discordRolls.unmatched.length > 0}
						{@const dRolls = sync.discordRolls}
						<div class="dyno-rolls-bar">
							<div class="dyno-rolls-info">
								<span class="field-label">Dyno d100</span>
								<span class="dyno-roll-pill tabular">
									{sync.state.p1.name}: <strong>{dRolls.p1Roll ? dRolls.p1Roll.value : '—'}</strong>
								</span>
								<span class="muted">vs</span>
								<span class="dyno-roll-pill tabular">
									{sync.state.p2.name}: <strong>{dRolls.p2Roll ? dRolls.p2Roll.value : '—'}</strong>
								</span>
								{#if dRolls.p1Roll && dRolls.p2Roll && dRolls.p1Roll.value !== dRolls.p2Roll.value}
									<span class="mini-tag pick">
										Roll winner: {dRolls.p1Roll.value > dRolls.p2Roll.value ? sync.state.p1.name : sync.state.p2.name}
									</span>
								{/if}
								{#if dRolls.error}
									<span class="muted">{dRolls.error}</span>
								{/if}
							</div>
							<div class="head-actions">
								<button
									class="act-btn"
									onclick={() => postDiscordRollAction({ action: 'poll' })}
								>
									Poll Rolls
								</button>
								<button
									class="act-btn"
									onclick={() => postDiscordRollAction({ action: 'clear' })}
								>
									Clear
								</button>
							</div>
						</div>

						{#if dRolls.unmatched.length > 0}
							<div class="dyno-unmatched">
								{#each dRolls.unmatched as uRoll (uRoll.userId)}
									<div class="dyno-unmatched-item tabular">
										<span>{uRoll.displayName} rolled <strong>{uRoll.value}</strong></span>
										<button
											class="act-btn"
											onclick={() =>
												postDiscordRollAction({
													action: 'assign',
													userId: uRoll.userId,
													slot: 'p1',
													playerName: sync.state.p1.name
												})}
										>
											Assign {sync.state.p1.name}
										</button>
										<button
											class="act-btn"
											onclick={() =>
												postDiscordRollAction({
													action: 'assign',
													userId: uRoll.userId,
													slot: 'p2',
													playerName: sync.state.p2.name
												})}
										>
											Assign {sync.state.p2.name}
										</button>
									</div>
								{/each}
							</div>
						{/if}
					{/if}

					<!-- Selectable Match Flow Box -->
					<div class="flow-box">
						<div class="flow-toolbar">
							<label class="field flow-select-field">
								<span>Match Flow Preset</span>
								<select
									value={sync.state.draftFlow.presetId}
									onchange={(e) => {
										const val = (e.target as HTMLSelectElement).value;
										if (val !== 'custom' && val !== 'beatkhana') selectFlowPreset(val);
									}}
								>
									{#each DRAFT_FLOW_PRESETS as preset}
										<option value={preset.id}>{preset.name}</option>
									{/each}
									{#if sync.state.draftFlow.presetId === 'beatkhana'}
										<option value="beatkhana">{sync.state.draftFlow.flowName} ({sync.state.draftFlow.steps.length} steps)</option>
									{/if}
									{#if sync.state.draftFlow.presetId === 'custom'}
										<option value="custom">Custom Match Flow ({sync.state.draftFlow.steps.length} steps)</option>
									{/if}
								</select>
							</label>

							<div class="flow-toggles">
								{#if remainingManualProtects > 0}
									<button
										class="btn primary"
										onclick={() => {
											sync.update((d) => {
												d.draftFlow.manualProtectsDone = true;
												d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(
													d.draftFlow,
													d.maps
												);
											});
											notify('Skipped remaining manual protects & synced to BeatKhana step');
										}}
										title="Jump directly to BeatKhana's current step without waiting for manual protects"
									>
										Skip Protects ({remainingManualProtects} left)
									</button>
								{/if}

								{#if sync.state.draftFlow.presetId === 'beatkhana' && !hasLeadingProtects}
									<button
										class="btn"
										onclick={() => {
											sync.update((d) => {
												d.draftFlow.steps = [
													{ actor: 'p1', action: 'protect' },
													{ actor: 'p2', action: 'protect' },
													...d.draftFlow.steps
												];
												d.draftFlow.manualProtectsDone = false;
												d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(
													d.draftFlow,
													d.maps
												);
											});
											notify('Added manual P1/P2 Protect steps before BeatKhana flow');
										}}
									>
										+ Add P1/P2 Protects
									</button>
								{/if}

								<button
									class="btn"
									class:active-toggle={sync.state.draftFlow.flipped}
									onclick={toggleFlipFlow}
									title="Swap P1 and P2 across every step in the flow"
								>
									{sync.state.draftFlow.flipped ? 'Flipped: P2 Starts' : 'Standard: P1 Starts'}
								</button>

								<button
									class="btn"
									class:active-toggle={sync.state.draftFlow.autoTiebreaker}
									onclick={() =>
										sync.update((d) => {
											d.draftFlow.autoTiebreaker = !d.draftFlow.autoTiebreaker;
										})}
									title="Automatically assign the final open map as Tiebreaker"
								>
									Auto-TB: {sync.state.draftFlow.autoTiebreaker ? 'On' : 'Off'}
								</button>

								<button
									class="btn"
									class:active-toggle={showFlowEditor}
									onclick={() => (showFlowEditor = !showFlowEditor)}
								>
									{showFlowEditor ? 'Done Editing Flow' : 'Customize Steps'}
								</button>

								<button
									class="btn"
									class:active-toggle={showManualOverride}
									onclick={() => (showManualOverride = !showManualOverride)}
								>
									{showManualOverride ? 'Hide Manual Override' : 'Manual Override'}
								</button>
							</div>
						</div>

						<!-- Live Flow Timeline -->
						<div class="flow-timeline">
							{#each effectiveFlowSteps as step, idx}
								{@const isDone = idx < sync.state.draftFlow.currentStepIndex}
								{@const isActive = idx === sync.state.draftFlow.currentStepIndex}
								{@const chosenMap = historyMapNameForStep(idx)}
								<div
									class="step-chip {step.action} {step.actor ?? 'tb'}"
									class:done={isDone}
									class:active={isActive}
								>
									<div class="step-chip-top">
										<span class="step-idx tabular">{idx + 1}</span>
										<span class="step-name">
											{formatStepShort(step, sync.state.p1.name, sync.state.p2.name)}
										</span>
									</div>
									{#if chosenMap}
										<div class="step-chosen">{chosenMap}</div>
									{:else if isActive}
										<div class="step-now">
											{sync.state.draftFlow.awaitingMapPlay ? 'Hidden (awaiting Map Played)' : 'Active step'}
										</div>
									{/if}
								</div>
							{/each}
						</div>

						<!-- Optional Custom Flow Step Builder -->
						{#if showFlowEditor}
							<div class="flow-editor">
								<div class="editor-head">
									<span class="field-label">Edit Match Flow Steps ({sync.state.draftFlow.steps.length})</span>
									<div class="add-step-row">
										<select bind:value={newStepActor} disabled={newStepAction === 'tiebreaker'}>
											<option value="p1">P1 ({sync.state.p1.name})</option>
											<option value="p2">P2 ({sync.state.p2.name})</option>
										</select>
										<select bind:value={newStepAction}>
											<option value="protect">Protect</option>
											<option value="ban">Ban</option>
											<option value="pick">Pick</option>
											<option value="tiebreaker">Tiebreaker</option>
										</select>
										<button class="btn primary" onclick={addCustomStep}>+ Add Step</button>
									</div>
								</div>

								<div class="editor-list">
									{#each sync.state.draftFlow.steps as step, idx}
										<div class="editor-row">
											<span class="step-idx tabular">{idx + 1}</span>
											<span class="editor-step-label">
												{formatStepShort(step, 'P1', 'P2')}
											</span>
											<div class="editor-row-btns">
												<button
													class="act-btn"
													disabled={idx === 0}
													onclick={() => moveCustomStep(idx, -1)}
												>
													↑
												</button>
												<button
													class="act-btn"
													disabled={idx === sync.state.draftFlow.steps.length - 1}
													onclick={() => moveCustomStep(idx, 1)}
												>
													↓
												</button>
												<button class="act-btn ban" onclick={() => removeCustomStep(idx)}>
													✕
												</button>
											</div>
										</div>
									{/each}
								</div>
							</div>
						{/if}
					</div>

					<div class="map-list">
						{#each sync.state.maps as map (map.id)}
							{@const eligibility = canApplyStepToMap(activeFlowStep, map)}
							<div
								class="map-row"
								class:is-picked={map.status === 'picked'}
								class:is-banned={map.status === 'banned'}
								class:is-protected={map.protectedBy !== null}
								class:is-tb={map.status === 'tiebreaker'}
							>
								<img src={map.coverUrl} alt={map.songName} class="row-cover" />
								<div class="row-info">
									<div class="row-title">
										<strong>{map.songName}</strong>
										<span class="mini-tag tabular">!bsr {map.key}</span>
										<span class="mini-tag">{map.difficulty === 'ExpertPlus' ? 'Expert+' : map.difficulty}</span>
										{#if map.modifiers && map.modifiers.length > 0}
											<span class="mini-tag mod tabular">{map.modifiers.join(' + ')}</span>
										{/if}
										{#if map.protectedBy}
											<span class="mini-tag gold">Protected ({map.protectedBy === 'p1' ? sync.state.p1.name : sync.state.p2.name})</span>
										{/if}
										{#if map.status === 'picked'}
											<span class="mini-tag pick">Pick #{map.pickOrder} ({map.actionedBy === 'p1' ? sync.state.p1.name : sync.state.p2.name})</span>
										{:else if map.status === 'banned'}
											<span class="mini-tag ban">Banned ({map.actionedBy === 'p1' ? sync.state.p1.name : sync.state.p2.name})</span>
										{:else if map.status === 'tiebreaker'}
											<span class="mini-tag tb">TB</span>
										{/if}
									</div>
									<div class="row-sub">
										{map.songAuthorName} — Mapped by {map.levelAuthorName} ({Math.round(map.bpm)} BPM / {map.nps} NPS)
									</div>
								</div>

								<!-- Primary Guided Flow Action -->
								<div class="row-flow-action">
									{#if activeFlowStep}
										<button
											class="guided-btn {activeFlowStep.action} {activeFlowStep.actor ?? 'tb'}"
											disabled={!eligibility.ok}
											onclick={() => applyCurrentFlowStep(map.id)}
										>
											{#if eligibility.ok}
												{formatStepShort(activeFlowStep, sync.state.p1.name, sync.state.p2.name)}
											{:else}
												{eligibility.reason}
											{/if}
										</button>
									{:else if isFlowComplete}
										<span class="flow-done-tag">Draft Done</span>
									{/if}

									<button
										class="act-btn"
										class:selected={editingMapId === map.id}
										onclick={() => (editingMapId = editingMapId === map.id ? null : map.id)}
									>
										Diff / Mods
									</button>

									<button
										class="act-btn"
										onclick={() => {
											sync.update((d) => {
												if (d.activeMapId !== map.id) {
													d.gameplay.p1Telemetry = emptyTelemetry();
													d.gameplay.p2Telemetry = emptyTelemetry();
												}
												d.activeMapId = map.id;
												d.preview.mapId = map.id;
											});
											endMapId = map.id;
											notify(`Active map set to ${map.songName}`);
										}}
									>
										Set Active
									</button>
								</div>

								<!-- Inline Difficulty & Modifiers Editor -->
								{#if editingMapId === map.id}
									<div class="map-meta-editor">
										<label class="inline-field">
											<span>Difficulty</span>
											<select
												value={map.difficulty}
												onchange={(e) =>
													setMapDifficulty(
														map.id,
														(e.target as HTMLSelectElement).value as PoolMap['difficulty']
													)}
											>
												{#each DIFFICULTY_OPTIONS as opt}
													<option value={opt.value}>{opt.label}</option>
												{/each}
											</select>
										</label>

										<div class="mods-picker">
											<span class="mods-label">Modifiers</span>
											<div class="mods-chips">
												{#each BEAT_SABER_MODIFIERS as mod}
													{@const isOn = map.modifiers?.includes(mod.code) ?? false}
													<button
														class="act-btn mod-chip tabular"
														class:selected={isOn}
														title={mod.label}
														onclick={() => toggleMapModifier(map.id, mod.code)}
													>
														{mod.code}
													</button>
												{/each}
												{#if map.modifiers && map.modifiers.length > 0}
													<button
														class="act-btn ban"
														onclick={() => clearMapModifiers(map.id)}
													>
														Clear Mods
													</button>
												{/if}
											</div>
										</div>
									</div>
								{/if}

								<!-- Optional Manual Override Drawer -->
								{#if showManualOverride}
									<div class="row-controls">
										<div class="btn-group">
											<button
												class="act-btn gold"
												class:selected={map.protectedBy === 'p1'}
												onclick={() => toggleProtect(map.id, 'p1')}
												title="Toggle P1 Protect"
											>
												Prot P1
											</button>
											<button
												class="act-btn gold"
												class:selected={map.protectedBy === 'p2'}
												onclick={() => toggleProtect(map.id, 'p2')}
												title="Toggle P2 Protect"
											>
												Prot P2
											</button>
										</div>

										<div class="btn-group">
											<button
												class="act-btn pick"
												class:selected={map.status === 'picked' && map.actionedBy === 'p1'}
												onclick={() => setMapPick(map.id, 'p1')}
											>
												Pick P1
											</button>
											<button
												class="act-btn pick"
												class:selected={map.status === 'picked' && map.actionedBy === 'p2'}
												onclick={() => setMapPick(map.id, 'p2')}
											>
												Pick P2
											</button>
										</div>

										<div class="btn-group">
											<button
												class="act-btn ban"
												class:selected={map.status === 'banned' && map.actionedBy === 'p1'}
												onclick={() => setMapBan(map.id, 'p1')}
											>
												Ban P1
											</button>
											<button
												class="act-btn ban"
												class:selected={map.status === 'banned' && map.actionedBy === 'p2'}
												onclick={() => setMapBan(map.id, 'p2')}
											>
												Ban P2
											</button>
										</div>

										<div class="btn-group">
											<button
												class="act-btn"
												class:selected={map.status === 'tiebreaker'}
												onclick={() => setMapTiebreaker(map.id)}
											>
												TB
											</button>
											<button class="act-btn" onclick={() => clearMapDraft(map.id)}>Clear</button>
										</div>
									</div>
								{/if}
							</div>
						{/each}
					</div>
				</div>
			{/if}

			<!-- TAB 2: MATCH & PLAYERS -->
			{#if activeTab === 'match'}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">Match &amp; Players</h2>
							<p class="muted">Update series score, round info, manual PFPs, or pull players from ScoreSaber (BeatLeader fallback).</p>
						</div>
						<button class="btn" onclick={swapPlayers}>Swap P1 ↔ P2</button>
					</div>

					<div class="grid-3">
						<label class="field">
							<span>Round Name</span>
							<input
								type="text"
								value={sync.state.roundName}
								oninput={(e) => {
									const val = (e.target as HTMLInputElement).value;
									sync.update((d) => {
										d.roundName = val;
									});
								}}
							/>
						</label>
						<label class="field">
							<span>Best Of</span>
							<select
								value={sync.state.bestOf}
								onchange={(e) => {
									const val = Number((e.target as HTMLSelectElement).value);
									sync.update((d) => {
										d.bestOf = val;
									});
								}}
							>
								<option value={3}>Bo3 (First to 2)</option>
								<option value={5}>Bo5 (First to 3)</option>
								<option value={7}>Bo7 (First to 4)</option>
							</select>
						</label>
						<label class="field">
							<span>Pool Label</span>
							<input
								type="text"
								value={sync.state.poolName}
								oninput={(e) => {
									const val = (e.target as HTMLInputElement).value;
									sync.update((d) => {
										d.poolName = val;
									});
								}}
							/>
						</label>
					</div>

					<div class="players-grid">
						{#each (['p1', 'p2'] as const) as slot}
							{@const player = sync.state[slot]}
							{@const isP1 = slot === 'p1'}
							<div class="player-editor {slot}">
								<div class="pe-head">
									<img src={player.avatarUrl} alt="" class="pe-avatar" />
									<div class="pe-title">
										<div class="pe-meta-line">
											<span class="pe-side {slot}-label">
												{isP1 ? 'Player 1 (Left)' : 'Player 2 (Right)'}
											</span>
											<span class="mini-tag">
												{player.source === 'beatleader' ? 'BeatLeader' : 'ScoreSaber'}
											</span>
										</div>
										<strong class="display">{player.name}</strong>
									</div>
									<div class="score-stepper">
										<button class="btn" onclick={() => adjustScore(slot, -1)}>−</button>
										<span class="step-val display tabular">{player.score}</span>
										<button class="btn primary" onclick={() => adjustScore(slot, 1)}>+</button>
									</div>
								</div>

								<div class="pe-replay-bar">
									<div class="pe-replay-left">
										<span class="pe-replay-lbl">Replays</span>
										<div class="mini-stepper">
											<button class="btn small" onclick={() => adjustReplays(slot, -1)}>−</button>
											<span class="mini-step-val tabular">
												{player.replaysRemaining} / {player.replaysMax}
											</span>
											<button class="btn small" onclick={() => adjustReplays(slot, 1)}>+</button>
										</div>
									</div>
									<div class="pe-replay-actions">
										<button
											class="btn primary small"
											onclick={() => triggerReplayCall(slot, true)}
											title="Use 1 replay, flag Replay Banner, and play Replay Call animation on overlay"
										>
											Call Replay
										</button>
										<button
											class="btn small"
											onclick={() => triggerReplayCall(slot, false)}
											title="Preview Replay Call animation without decrementing replay count"
										>
											Preview Anim
										</button>
									</div>
								</div>

								<div class="lookup-row">
									<input
										type="text"
										placeholder="ScoreSaber / BeatLeader URL, ID, or name..."
										value={isP1 ? p1Query : p2Query}
										oninput={(e) => {
											const v = (e.target as HTMLInputElement).value;
											if (isP1) p1Query = v;
											else p2Query = v;
										}}
										onkeydown={(e) => e.key === 'Enter' && lookupPlayer(slot)}
									/>
									<button
										class="btn"
										disabled={fetchingPlayer === slot}
										onclick={() => lookupPlayer(slot)}
									>
										{fetchingPlayer === slot ? 'Fetching...' : 'Fetch Player'}
									</button>
								</div>

								<div class="grid-2">
									<label class="field">
										<span>Display Name</span>
										<input
											type="text"
											value={player.name}
											oninput={(e) => {
												const v = (e.target as HTMLInputElement).value;
												sync.update((d) => {
													d[slot].name = v;
												});
											}}
										/>
									</label>
									<label class="field">
										<span>Seed #</span>
										<input
											type="number"
											min="0"
											value={player.seed}
											oninput={(e) => {
												const parsed = parseInt((e.target as HTMLInputElement).value, 10);
												if (Number.isFinite(parsed) && parsed >= 0) {
													sync.update((d) => {
														d[slot].seed = parsed;
													});
												}
											}}
										/>
									</label>
								</div>

								<div class="field">
									<span>Profile Picture (URL or local upload)</span>
									<div class="lookup-row">
										<input
											type="text"
											placeholder="https://... or upload an image"
											value={player.avatarUrl.startsWith('data:') || player.avatarUrl === DEFAULT_FALLBACK_AVATAR ? '' : player.avatarUrl}
											oninput={(e) => {
												const v = (e.target as HTMLInputElement).value.trim();
												sync.update((d) => {
													d[slot].avatarUrl = v || DEFAULT_FALLBACK_AVATAR;
												});
											}}
										/>
										<label class="btn file-btn">
											Upload PFP
											<input
												type="file"
												accept="image/*"
												onchange={(e) => handlePfpUpload(slot, e)}
												hidden
											/>
										</label>
									</div>
								</div>
							</div>
						{/each}
					</div>

					<!-- Break / Timeout (5 Min) & Replay Quota Panel -->
					<div class="broadcast-ops-card">
						<div class="ops-head">
							<div>
								<h3 class="display">Break / Timeout &amp; Replays</h3>
								<p class="muted">
									Trigger a 5-minute break curtain on the overlay (syncs with BeatKhana!
									<code>match:callTimeout</code> / <code>match:endTimeout</code> when connected) or manage
									replay quotas.
								</p>
							</div>
							<span class="ops-sync-tag" class:online={sync.state.beatkhana.enabled && bkBridge.hasLiveMatch}>
								{sync.state.beatkhana.enabled && bkBridge.hasLiveMatch
									? 'BeatKhana! Timeout Sync Live'
									: 'Local Overlay Mode'}
							</span>
						</div>

						<div class="ops-grid">
							<div class="ops-block">
								<div class="ops-block-head">
									<span class="ops-label">Break Duration</span>
									<div class="ops-presets">
										{#each [180, 300, 600] as sec}
											<button
												class="btn small"
												class:primary={breakDurationSec === sec}
												onclick={() => (breakDurationSec = sec)}
											>
												{sec / 60}m
											</button>
										{/each}
									</div>
								</div>

								<div class="ops-btn-row">
									<button
										class="btn p1-tint"
										disabled={breakBusy}
										onclick={() => startBreakTimeout('team', 'p1')}
									>
										{sync.state.p1.name} Break ({formatDuration(breakDurationSec)})
									</button>
									<button
										class="btn p2-tint"
										disabled={breakBusy}
										onclick={() => startBreakTimeout('team', 'p2')}
									>
										{sync.state.p2.name} Break ({formatDuration(breakDurationSec)})
									</button>
									<button
										class="btn primary"
										disabled={breakBusy}
										onclick={() => startBreakTimeout('technical', null)}
									>
										Technical Break ({formatDuration(breakDurationSec)})
									</button>
								</div>

								{#if breakRemainingSec > 0}
									<div class="ops-active-break tabular">
										<div class="ops-active-meta">
											<span class="ops-active-clock display">{formatDuration(breakRemainingSec)}</span>
											<span>
												Active: <strong>{sync.state.breakTimeout.callerName}</strong>
												({sync.state.breakTimeout.source === 'beatkhana' ? 'BeatKhana!' : 'Manual'})
											</span>
										</div>
										<div class="ops-active-btns">
											<button class="btn small" onclick={() => extendBreakTimeout(60)}>+1:00</button>
											<button
												class="btn danger small"
												disabled={breakBusy}
												onclick={endBreakTimeout}
											>
												End Break
											</button>
										</div>
									</div>
								{/if}

								{#if breakStatusHint}
									<div class="ops-hint muted">{breakStatusHint}</div>
								{:else if bkBridge.timeoutAvailability && !bkBridge.timeoutAvailability.allowed && bkBridge.timeoutAvailability.reason}
									<div class="ops-hint muted">
										BeatKhana! status: {bkBridge.timeoutAvailability.reason} (override enabled for host/ref)
									</div>
								{/if}
							</div>

							<div class="ops-block">
								<div class="ops-block-head">
									<span class="ops-label">Match Replay Quota</span>
									<div class="ops-presets">
										{#each [1, 2, 3] as maxR}
											<button
												class="btn small"
												class:primary={sync.state.p1.replaysMax === maxR &&
													sync.state.p2.replaysMax === maxR}
												onclick={() => setMaxReplays(maxR)}
											>
												Max {maxR}
											</button>
										{/each}
									</div>
								</div>
								<div class="ops-btn-row">
									<button class="btn" onclick={resetReplays}>Reset Both Replays</button>
								</div>
							</div>
						</div>
					</div>
				</div>
			{/if}

			<!-- TAB 3: WAITING SCREEN -->
			{#if activeTab === 'waiting'}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">Waiting for Match</h2>
							<p class="muted">Control countdown timer, center headline, and countdown label.</p>
						</div>
						<button class="btn primary" onclick={() => sync.setScene('waiting')}>
							Show Waiting Scene
						</button>
					</div>

					<div class="countdown-controls">
						<div class="preset-row">
							<button class="btn" onclick={() => setCountdownDuration(60)}>1:00</button>
							<button class="btn" onclick={() => setCountdownDuration(180)}>3:00</button>
							<button class="btn" onclick={() => setCountdownDuration(300)}>5:00</button>
							<button class="btn" onclick={() => setCountdownDuration(600)}>10:00</button>
							<button class="btn primary" onclick={toggleCountdown}>
								{sync.state.waiting.countdown.running ? 'Pause Timer' : 'Start Timer'}
							</button>
						</div>

						<div class="custom-cd">
							<label class="field">
								<span>Minutes</span>
								<input type="number" min="0" max="120" bind:value={cdMinutes} />
							</label>
							<label class="field">
								<span>Seconds</span>
								<input type="number" min="0" max="59" bind:value={cdSeconds} />
							</label>
							<button
								class="btn"
								onclick={() =>
									setCountdownDuration((Number(cdMinutes) || 0) * 60 + (Number(cdSeconds) || 0), false)}
							>
								Set Timer
							</button>
							<label class="field">
								<span>Target Clock Time</span>
								<input type="datetime-local" class="cd-datetime" bind:value={cdTargetInput} />
							</label>
							<button class="btn" onclick={setCountdownUntilInput}>Count Until Time</button>
						</div>

						{#if sync.state.waiting.countdown.scheduledMatchTimeMs}
							{@const schedMs = sync.state.waiting.countdown.scheduledMatchTimeMs}
							{@const isTargetActive =
								sync.state.waiting.countdown.running &&
								sync.state.waiting.countdown.targetTimeMs === schedMs}
							<div class="dyno-rolls-bar">
								<div class="dyno-rolls-info">
									<span class="field-label">Match Start Time</span>
									<strong class="tabular">{formatLocalMatchTime(schedMs)}</strong>
									{#if isTargetActive}
										<span class="mini-tag pick">Counting to start</span>
									{/if}
								</div>
								<button
									class="btn primary"
									onclick={() => setCountdownUntil(schedMs, 'Match Start')}
								>
									Count Until Match Start
								</button>
							</div>
						{/if}
					</div>

					<div class="grid-2">
						<label class="field">
							<span>Center Seal Headline</span>
							<input
								type="text"
								value={sync.state.waiting.headline}
								oninput={(e) => {
									const v = (e.target as HTMLInputElement).value;
									sync.update((d) => {
										d.waiting.headline = v;
									});
								}}
							/>
						</label>
						<label class="field">
							<span>Countdown Label</span>
							<input
								type="text"
								value={sync.state.waiting.countdown.label}
								oninput={(e) => {
									const v = (e.target as HTMLInputElement).value;
									sync.update((d) => {
										d.waiting.countdown.label = v;
									});
								}}
							/>
						</label>
					</div>
				</div>
			{/if}

			<!-- TAB 4: MAP PREVIEW (.mp4) -->
			{#if activeTab === 'preview'}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">Local Map Preview (.mp4)</h2>
							<p class="muted">
								Drop <code>.mp4</code> files into <code>static/previews/</code> named by BeatSaver key (e.g.
								<code>4dc1c.mp4</code>) or hash. If no file matches, the overlay shows a pure black screen.
							</p>
						</div>
						<div class="head-actions">
							<button class="btn" onclick={refreshPreviews} disabled={loadingPreviews}>
								{loadingPreviews ? 'Scanning...' : 'Rescan Folder'}
							</button>
							<button class="btn primary" onclick={() => sync.setScene('preview')}>
								Show Preview Scene
							</button>
						</div>
					</div>

					<div class="grid-2">
						<label class="field">
							<span>Preview Map (for auto-match &amp; Lower-Third)</span>
							<select
								value={sync.state.preview.mapId ?? ''}
								onchange={(e) => {
									const v = (e.target as HTMLSelectElement).value || null;
									sync.update((d) => {
										d.preview.mapId = v;
										d.preview.restartToken += 1;
									});
								}}
							>
								{#each sync.state.maps as m}
									<option value={m.id}>!bsr {m.key} — {m.songName}</option>
								{/each}
							</select>
						</label>

						<label class="field">
							<span>Local Video Override ({previewFiles.length} found)</span>
							<select
								value={sync.state.preview.manualFile ?? ''}
								onchange={(e) => {
									const v = (e.target as HTMLSelectElement).value || null;
									sync.update((d) => {
										d.preview.manualFile = v;
										d.preview.forceBlack = false;
										d.preview.restartToken += 1;
									});
								}}
							>
								<option value="">Auto-match by map key / hash</option>
								{#each previewFiles as f}
									<option value={f.filename}>{f.filename}</option>
								{/each}
							</select>
						</label>
					</div>

					<div class="playback-bar">
						<button
							class="btn primary"
							onclick={() =>
								sync.update((d) => {
									d.preview.playing = !d.preview.playing;
								})}
						>
							{sync.state.preview.playing ? 'Pause Video' : 'Play Video'}
						</button>
						<button
							class="btn"
							onclick={() =>
								sync.update((d) => {
									d.preview.restartToken += 1;
									d.preview.forceShowcase = false;
									d.preview.playing = true;
								})}
						>
							Restart 0:00
						</button>
						<button
							class="btn"
							class:active-toggle={sync.state.preview.muted}
							onclick={() =>
								sync.update((d) => {
									d.preview.muted = !d.preview.muted;
								})}
						>
							{sync.state.preview.muted ? 'Muted' : 'Audio On'}
						</button>
						<button
							class="btn"
							class:active-toggle={sync.state.preview.showHud}
							onclick={() =>
								sync.update((d) => {
									d.preview.showHud = !d.preview.showHud;
								})}
						>
							HUD: {sync.state.preview.showHud ? 'Visible' : 'Hidden'}
						</button>
						<button
							class="btn"
							class:active-toggle={sync.state.preview.forceShowcase}
							onclick={() =>
								sync.update((d) => {
									d.preview.forceShowcase = !d.preview.forceShowcase;
								})}
						>
							{sync.state.preview.forceShowcase ? 'Split Showcase Active' : 'Force Split Showcase'}
						</button>
						<button
							class="btn"
							class:active-toggle={sync.state.preview.forceBlack}
							onclick={() =>
								sync.update((d) => {
									d.preview.forceBlack = !d.preview.forceBlack;
								})}
						>
							{sync.state.preview.forceBlack ? 'Black Screen Forced' : 'Force Black Screen'}
						</button>
					</div>

					<div class="grid-2">
						<label class="field">
							<span>Blur &amp; Split Showcase After (seconds, 0 = off)</span>
							<input
								type="number"
								min="0"
								max="300"
								value={sync.state.preview.blurAfterSeconds}
								oninput={(e) => {
									const v = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
									sync.update((d) => {
										d.preview.blurAfterSeconds = v;
									});
								}}
							/>
						</label>

						<div class="field">
							<span>Volume ({Math.round(sync.state.preview.volume * 100)}%)</span>
							<input
								type="range"
								min="0"
								max="1"
								step="0.05"
								value={sync.state.preview.volume}
								oninput={(e) => {
									const v = Number((e.target as HTMLInputElement).value);
									sync.update((d) => {
										d.preview.volume = v;
									});
								}}
							/>
						</div>
					</div>

					{#if previewFiles.length === 0}
						<div class="empty-box">
							No <code>.mp4</code> files currently detected in <code>static/previews/</code>. The Map Preview
							scene will render a pure black screen until a video file is added.
						</div>
					{/if}
				</div>
			{/if}

			<!-- TAB 5: MAP END RESULT -->
			{#if activeTab === 'mapend'}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">Map End Result</h2>
							<p class="muted">Enter map accuracies and scores, then push to the Map End scene.</p>
						</div>
						<div class="head-actions">
							<button class="btn" onclick={clearSeriesLog}>
								Clear Series Log
							</button>
						</div>
					</div>

					<div class="grid-2">
						<label class="field">
							<span>Map Played</span>
							<select bind:value={endMapId}>
								{#each sync.state.maps as m}
									<option value={m.id}>!bsr {m.key} — {m.songName}</option>
								{/each}
							</select>
						</label>

						<label class="field">
							<span>Winner Determination</span>
							<select bind:value={endWinnerMode}>
								<option value="auto">Auto (higher score)</option>
								<option value="p1">Force {sync.state.p1.name} (P1)</option>
								<option value="p2">Force {sync.state.p2.name} (P2)</option>
								<option value="draw">Draw</option>
							</select>
						</label>
					</div>

					<div class="players-grid">
						<div class="player-editor p1">
							<div class="pe-side p1-label">{sync.state.p1.name} (P1)</div>
							<div class="grid-2">
								<label class="field">
									<span>Accuracy (%)</span>
									<input type="number" step="0.01" min="0" max="100" bind:value={endP1Acc} />
								</label>
								<label class="field">
									<span>Score</span>
									<input type="number" step="100" min="0" bind:value={endP1Score} />
								</label>
								<label class="field">
									<span>Misses</span>
									<input type="number" min="0" bind:value={endP1Misses} />
								</label>
								<label class="field">
									<span>Bad Cuts</span>
									<input type="number" min="0" bind:value={endP1BadCuts} />
								</label>
							</div>
							<label class="check-field">
								<input type="checkbox" bind:checked={endP1Fc} />
								<span>Full Combo (FC)</span>
							</label>
						</div>

						<div class="player-editor p2">
							<div class="pe-side p2-label">{sync.state.p2.name} (P2)</div>
							<div class="grid-2">
								<label class="field">
									<span>Accuracy (%)</span>
									<input type="number" step="0.01" min="0" max="100" bind:value={endP2Acc} />
								</label>
								<label class="field">
									<span>Score</span>
									<input type="number" step="100" min="0" bind:value={endP2Score} />
								</label>
								<label class="field">
									<span>Misses</span>
									<input type="number" min="0" bind:value={endP2Misses} />
								</label>
								<label class="field">
									<span>Bad Cuts</span>
									<input type="number" min="0" bind:value={endP2BadCuts} />
								</label>
							</div>
							<label class="check-field">
								<input type="checkbox" bind:checked={endP2Fc} />
								<span>Full Combo (FC)</span>
							</label>
						</div>
					</div>

					<div class="push-bar">
						<button class="btn" onclick={() => pushMapResult({ addPoint: false, switchScene: false })}>
							Update Display Only
						</button>
						<button class="btn" onclick={() => pushMapResult({ addPoint: false, switchScene: true })}>
							Update &amp; Switch to Map End
						</button>
						<button
							class="btn primary"
							onclick={() => pushMapResult({ addPoint: true, switchScene: true })}
						>
							Record Result + Add Series Point &amp; Switch
						</button>
						<button class="btn" onclick={() => sync.setScene('matchend')}>
							Show Match End Overview
						</button>
					</div>

					<!-- Recorded Series Overview Log (feeds Match End screen) -->
					<div class="history-box">
						<div class="history-head">
							<span class="field-label">
								Match Overview Log ({sync.state.mapEnd.history.length} recorded maps)
							</span>
						</div>
						{#if sync.state.mapEnd.history.length === 0}
							<p class="muted">
								Click "Record Result + Add Series Point" after each map to build the Match End overview.
							</p>
						{:else}
							<div class="history-list">
								{#each sync.state.mapEnd.history as entry, idx}
									<div class="history-row tabular">
										<span class="mini-tag">M{idx + 1}</span>
										<strong class="history-map">{entry.mapName}</strong>
										<span class="history-scores">
											{sync.state.p1.name} {entry.p1.accuracy.toFixed(2)}% vs {sync.state.p2.name}
											{entry.p2.accuracy.toFixed(2)}%
										</span>
										<button
											class="act-btn ban"
											onclick={() => removeHistoryEntry(idx)}
										>
											Remove
										</button>
									</div>
								{/each}
							</div>
						{/if}
					</div>
				</div>
			{/if}

			<!-- TAB 6: BEATKHANA! LIVE INTEGRATION -->
			{#if activeTab === 'beatkhana'}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">BeatKhana! &amp; Replay Compositor</h2>
							<p class="muted">
								Connect live match data, picks/bans, synchronized ChroViewer replays, and real-time TA scores —
								or stay in Manual Mode anytime.
							</p>
						</div>
						<div class="head-actions">
							{#if sync.state.beatkhana.enabled}
								<button class="btn" onclick={reconnectBeatKhana}>Reconnect</button>
								<button class="btn danger" onclick={() => toggleBeatKhanaLive(false)}>
									Switch to Manual Mode
								</button>
							{:else}
								<button class="btn primary" onclick={() => toggleBeatKhanaLive(true)}>
									Enable BeatKhana! Live Mode
								</button>
							{/if}
						</div>
					</div>

					<!-- Connection Status Strip -->
					<div class="bk-status-grid">
						<div class="bk-status-card" class:ok={bkBridge.wsStatus === 'authenticated'} class:err={bkBridge.wsStatus === 'error'}>
							<span class="bk-k">BeatKhana! WebSocket</span>
							<strong class="bk-v">{bkBridge.wsMessage}</strong>
						</div>
						<div class="bk-status-card" class:ok={bkBridge.taStatus === 'in_match' || bkBridge.taStatus === 'connected'} class:err={bkBridge.taStatus === 'error'}>
							<span class="bk-k">TournamentAssistant (TA)</span>
							<strong class="bk-v">{bkBridge.taMessage}</strong>
						</div>
					</div>

					<!-- Gameplay HUD Test Controls -->
					<div class="playback-bar">
						<button
							class="btn"
							class:active-toggle={sync.state.gameplay.replay.enabled}
							onclick={() =>
								sync.update((d) => {
									d.gameplay.replay.enabled = !d.gameplay.replay.enabled;
								})}
						>
							{sync.state.gameplay.replay.enabled
								? 'Replay Compositor: On'
								: 'Replay Compositor: Off'}
						</button>
						<button
							class="btn"
							class:active-toggle={sync.state.gameplay.simulateLive}
							onclick={() =>
								sync.update((d) => {
									d.gameplay.simulateLive = !d.gameplay.simulateLive;
								})}
						>
							{sync.state.gameplay.simulateLive ? 'Live Gameplay HUD Simulated' : 'Simulate Live Gameplay HUD'}
						</button>
						<button
							class="btn"
							class:active-toggle={sync.state.gameplay.isReplay}
							onclick={() =>
								sync.update((d) => {
									d.gameplay.isReplay = !d.gameplay.isReplay;
									d.gameplay.replaySide = d.gameplay.isReplay ? 'left' : null;
									d.gameplay.toBeatAccuracy = d.gameplay.isReplay ? 95.88 : 0;
									d.gameplay.toBeatScore = d.gameplay.isReplay ? 541090 : 0;
								})}
						>
							{sync.state.gameplay.isReplay ? 'Replay Banner: On' : 'Preview Replay Banner'}
						</button>
						<button class="btn" onclick={() => sync.setScene('gameplay')}>Show Gameplay Scene</button>
					</div>

					<!-- Synchronized Replay Compositor (ChroViewer) Settings -->
					<div class="bk-auth-box">
						<div class="history-head">
							<span class="field-label">Replay Compositor (ChroViewer Multiview)</span>
						</div>

						<div class="grid-3">
							<label class="field">
								<span>Sync Mode</span>
								<select
									value={sync.state.gameplay.replay.syncKind}
									onchange={(e) => {
										const v = (e.target as HTMLSelectElement).value as ReplaySyncKind;
										sync.update((d) => {
											d.gameplay.replay.syncKind = v;
										});
									}}
								>
									{#each syncOptions as opt}
										<option value={opt.value}>{opt.label}</option>
									{/each}
								</select>
							</label>

							<label class="field">
								<span>Saber Model</span>
								<select
									value={sync.state.gameplay.replay.saber}
									onchange={(e) => {
										const v = (e.target as HTMLSelectElement).value as ReplaySaberModel;
										sync.update((d) => {
											d.gameplay.replay.saber = v;
										});
									}}
								>
									{#each saberOptions as opt}
										<option value={opt.value}>{opt.label}</option>
									{/each}
								</select>
							</label>

							<label class="field">
								<span>Lighting Mode</span>
								<select
									value={sync.state.gameplay.replay.lights}
									onchange={(e) => {
										const v = (e.target as HTMLSelectElement).value as ReplayLightMode;
										sync.update((d) => {
											d.gameplay.replay.lights = v;
										});
									}}
								>
									{#each lightOptions as opt}
										<option value={opt.value}>{opt.label}</option>
									{/each}
								</select>
							</label>
						</div>

						<div class="grid-3">
							<div class="field">
								<span>Master Volume ({Math.round(sync.state.gameplay.replay.masterVolume * 100)}%)</span>
								<input
									type="range"
									min="0"
									max="1"
									step="0.05"
									value={sync.state.gameplay.replay.masterVolume}
									oninput={(e) => {
										const v = Number((e.target as HTMLInputElement).value);
										sync.update((d) => {
											d.gameplay.replay.masterVolume = v;
										});
									}}
								/>
							</div>

							<div class="field">
								<span>Hitsound Volume ({Math.round(sync.state.gameplay.replay.hitsoundVolume * 100)}%)</span>
								<input
									type="range"
									min="0"
									max="1"
									step="0.05"
									value={sync.state.gameplay.replay.hitsoundVolume}
									oninput={(e) => {
										const v = Number((e.target as HTMLInputElement).value);
										sync.update((d) => {
											d.gameplay.replay.hitsoundVolume = v;
										});
									}}
								/>
							</div>

							<label class="field">
								<span>Wait Timeout (seconds)</span>
								<input
									type="number"
									min="1"
									max="60"
									value={sync.state.gameplay.replay.waitSeconds}
									oninput={(e) => {
										const v = Math.max(1, Math.min(60, Number((e.target as HTMLInputElement).value) || 30));
										sync.update((d) => {
											d.gameplay.replay.waitSeconds = v;
										});
									}}
								/>
							</label>
						</div>

						<div class="grid-2">
							{#each (['p1', 'p2'] as const) as slot}
								<label class="field">
									<span>{sync.state[slot].name} Numeric Platform ID ({slot.toUpperCase()})</span>
									<input
										type="text"
										placeholder={slot === 'p1' ? 'e.g. 76561199105171243' : 'e.g. 76561198873815741'}
										value={sync.state[slot].scoresaberId}
										oninput={(e) => {
											const v = (e.target as HTMLInputElement).value.trim();
											sync.update((d) => {
												d[slot].scoresaberId = v;
												if (/^\d+$/.test(v)) {
													const rest = (d[slot].platformIds ?? []).filter((id) => id !== v);
													d[slot].platformIds = [v, ...rest];
												}
											});
										}}
									/>
								</label>
							{/each}
						</div>

						<div class="playback-bar">
							<label class="check-field">
								<input
									type="checkbox"
									checked={sync.state.gameplay.replay.disableGameUI}
									onchange={(e) => {
										const checked = (e.target as HTMLInputElement).checked;
										sync.update((d) => {
											d.gameplay.replay.disableGameUI = checked;
										});
									}}
								/>
								<span>Hide In-Game HUD (use BSSC broadcast HUD)</span>
							</label>
							<label class="check-field">
								<input
									type="checkbox"
									checked={sync.state.gameplay.replay.hidePlatform}
									onchange={(e) => {
										const checked = (e.target as HTMLInputElement).checked;
										sync.update((d) => {
											d.gameplay.replay.hidePlatform = checked;
										});
									}}
								/>
								<span>Hide Beat Saber Platform</span>
							</label>
						</div>
					</div>

					<!-- Tournament Slug + Auto-Lookup -->
					<div class="lookup-row">
						<input
							type="text"
							placeholder="BeatKhana! Tournament Slug (e.g. BSSC2026)"
							value={sync.state.beatkhana.tournamentSlug}
							oninput={(e) => {
								const v = (e.target as HTMLInputElement).value;
								sync.update((d) => {
									d.beatkhana.tournamentSlug = v;
								});
							}}
						/>
						<button class="btn" disabled={loadingUpcoming} onclick={fetchBeatKhanaUpcoming}>
							{loadingUpcoming ? 'Fetching...' : 'Auto-Find GUID & Upcoming Matches'}
						</button>
					</div>

					<div class="grid-3">
						<label class="field">
							<span>Tournament GUID (UUID)</span>
							<input
								type="text"
								placeholder="Auto-filled from Slug above"
								value={sync.state.beatkhana.tournamentGuid}
								oninput={(e) => {
									const v = (e.target as HTMLInputElement).value.trim();
									sync.update((d) => {
										d.beatkhana.tournamentGuid = v;
									});
								}}
							/>
						</label>

						<label class="field">
							<span>Overlay GUID (optional)</span>
							<input
								type="text"
								placeholder="From beatkhana.com/overlay/manage/..."
								value={sync.state.beatkhana.overlayGuid}
								oninput={(e) => {
									const v = (e.target as HTMLInputElement).value.trim();
									sync.update((d) => {
										d.beatkhana.overlayGuid = v;
									});
								}}
							/>
						</label>

						<label class="field">
							<span>Direct Match GUID (optional)</span>
							<input
								type="text"
								placeholder="Or follow any single match directly"
								value={sync.state.beatkhana.matchGuid}
								oninput={(e) => {
									const v = (e.target as HTMLInputElement).value.trim();
									sync.update((d) => {
										d.beatkhana.matchGuid = v;
									});
								}}
							/>
						</label>
					</div>

					<!-- BeatKhana! Auth: Personal API Key OR BeatKhana OAuth 2.0 (PKCE) -->
					<div class="bk-auth-box">
						<label class="field">
							<span>BeatKhana! API Key (<code>bk_...</code> — fastest) or OAuth Access Token</span>
							<input
								type="password"
								placeholder="Paste bk_... API key from beatkhana.com/developers, or sign in via OAuth below"
								value={sync.state.beatkhana.authToken}
								oninput={(e) => {
									const v = (e.target as HTMLInputElement).value.trim();
									sync.update((d) => {
										d.beatkhana.authToken = v;
									});
								}}
							/>
						</label>

						<div class="grid-2">
							<label class="field">
								<span>BeatKhana! OAuth Client ID (optional, from beatkhana.com/developers)</span>
								<input
									type="text"
									placeholder="From beatkhana.com/developers -> Applications"
									value={sync.state.beatkhana.oauthClientId}
									oninput={(e) => {
										const v = (e.target as HTMLInputElement).value.trim();
										sync.update((d) => {
											d.beatkhana.oauthClientId = v;
										});
									}}
								/>
							</label>

							<label class="field">
								<span>OAuth Client Secret (leave blank for Public PKCE apps)</span>
								<input
									type="password"
									placeholder="Optional — only for confidential BeatKhana OAuth apps"
									value={sync.state.beatkhana.oauthClientSecret}
									oninput={(e) => {
										const v = (e.target as HTMLInputElement).value.trim();
										sync.update((d) => {
											d.beatkhana.oauthClientSecret = v;
										});
									}}
								/>
							</label>
						</div>

						<div class="playback-bar">
							<button
								class="btn primary"
								disabled={savingBkCreds}
								onclick={() => saveBeatKhanaCredentials(false)}
							>
								{savingBkCreds ? 'Saving...' : 'Save Credentials'}
							</button>
							<button class="btn" onclick={startBeatKhanaOAuth}>Sign in with BeatKhana! (OAuth)</button>
							{#if sync.state.beatkhana.refreshToken || sync.state.beatkhana.hasRefreshToken}
								<button class="btn" onclick={refreshBeatKhanaToken}>Refresh OAuth Token</button>
							{/if}
							{#if sync.state.beatkhana.authToken || sync.state.beatkhana.hasRefreshToken}
								<button
									class="btn danger"
									onclick={async () => {
										sync.update((d) => {
											d.beatkhana.authToken = '';
											d.beatkhana.refreshToken = '';
											d.beatkhana.hasAuthToken = false;
											d.beatkhana.hasRefreshToken = false;
										});
										await saveBeatKhanaCredentials(true, { clearToken: true });
										notify('Cleared saved token');
									}}
								>
									Clear Token
								</button>
							{/if}
							{#if sync.state.beatkhana.tournamentSlug && sync.state.beatkhana.overlayGuid}
								<a
									class="btn"
									href={`https://beatkhana.com/overlay/manage/${sync.state.beatkhana.tournamentSlug}/${sync.state.beatkhana.overlayGuid}`}
									target="_blank"
									rel="noreferrer"
								>
									Open BK Overlay Manager
								</a>
								<a
									class="btn"
									href={`https://beatkhana.com/coordinate/${sync.state.beatkhana.tournamentSlug}/${sync.state.beatkhana.overlayGuid}`}
									target="_blank"
									rel="noreferrer"
								>
									Open BK Coordinator
								</a>
							{/if}
							<button class="btn" onclick={() => (showBkAdvanced = !showBkAdvanced)}>
								{showBkAdvanced ? 'Hide Endpoints' : 'Advanced Endpoints'}
							</button>
						</div>

						<p class="muted">
							{#if bkCredsSavedAt}
								Saved to <code>beatkhana.config.json</code> at {bkCredsSavedAt}.
							{/if}
							BeatKhana! OAuth Redirect URI: <code>{bkRedirectUri}</code> · Required scopes:
							<code>{sync.state.beatkhana.oauthScopes}</code>
						</p>
					</div>

					{#if showBkAdvanced}
						<div class="grid-2">
							<label class="field">
								<span>BeatKhana! WebSocket URL</span>
								<input
									type="text"
									value={sync.state.beatkhana.wsUrl}
									oninput={(e) => {
										const v = (e.target as HTMLInputElement).value.trim();
										sync.update((d) => {
											d.beatkhana.wsUrl = v;
										});
									}}
								/>
							</label>
							<label class="field">
								<span>BeatKhana! API URL</span>
								<input
									type="text"
									value={sync.state.beatkhana.apiUrl}
									oninput={(e) => {
										const v = (e.target as HTMLInputElement).value.trim();
										sync.update((d) => {
											d.beatkhana.apiUrl = v;
										});
									}}
								/>
							</label>
							<label class="field">
								<span>TournamentAssistant Host</span>
								<input
									type="text"
									value={sync.state.beatkhana.taHost}
									oninput={(e) => {
										const v = (e.target as HTMLInputElement).value.trim();
										sync.update((d) => {
											d.beatkhana.taHost = v;
										});
									}}
								/>
							</label>
							<label class="field">
								<span>TournamentAssistant Port</span>
								<input
									type="text"
									value={sync.state.beatkhana.taPort}
									oninput={(e) => {
										const v = (e.target as HTMLInputElement).value.trim();
										sync.update((d) => {
											d.beatkhana.taPort = v;
										});
									}}
								/>
							</label>
						</div>
					{/if}

					<!-- Upcoming Matches from BeatKhana REST -->
					{#if upcomingBkMatches.length > 0}
						<div class="history-box">
							<span class="field-label">Upcoming BeatKhana! Matches ({upcomingBkMatches.length})</span>
							<div class="history-list">
								{#each upcomingBkMatches as m}
									{@const startMs = parseMatchStartTimeMs(m?.scheduledTime ?? m?.startTime ?? null)}
									<div class="history-row">
										<span class="mini-tag">{m.matchType || m.bracketName || 'Match'}</span>
										{#if startMs}
											<span class="mini-tag tabular">{formatLocalMatchTime(startMs)}</span>
										{/if}
										<strong class="history-map">
											{upcomingMatchLabel(m)}
										</strong>
										{#if startMs}
											<button
												class="act-btn"
												onclick={() => {
													loadUpcomingMatchIntoWaiting(m);
													setCountdownUntil(startMs, upcomingMatchLabel(m));
												}}
												title="Load match into Waiting Screen and count down until its start time"
											>
												Timer to Start
											</button>
										{/if}
										<button class="act-btn" onclick={() => loadUpcomingMatchIntoWaiting(m)}>
											Load Waiting
										</button>
										{#if m.guid}
											<button
												class="act-btn pick"
												onclick={async () => {
													sync.update((d) => {
														d.beatkhana.matchGuid = String(m.guid);
														d.beatkhana.enabled = true;
													});
													await saveBeatKhanaCredentials(true);
													bkBridge.connect($state.snapshot(sync.state.beatkhana));
													notify(`Following live match: ${upcomingMatchLabel(m)}`);
												}}
											>
												Follow Live
											</button>
										{/if}
									</div>
								{/each}
							</div>
						</div>
					{/if}
				</div>
			{/if}

			<!-- TAB 7: CASTERS (BEATKHANA!) & DISCORD PROTECT ANNOUNCER -->
			{#if activeTab === 'casters'}
				{@const liveVc = sync.castersLive}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">Casters &amp; Discord Announcer</h2>
							<p class="muted">
								Casters &amp; speaking state sync live from BeatKhana!'s bot; our bot posts Protect actions to Discord.
							</p>
						</div>
						<div class="head-actions">
							<div class="conn-pill" class:online={liveVc.status === 'voice_connected'}>
								<span class="conn-dot"></span>
								<span>
									{liveVc.status === 'voice_connected'
										? `BeatKhana! Casters Live${liveVc.channelName ? ` (${liveVc.channelName})` : ''}`
										: liveVc.status === 'ready'
											? 'BeatKhana! Ready'
											: 'Connect BeatKhana! Match'}
								</span>
							</div>
							<button class="btn primary" onclick={() => sync.setScene('casters')}>
								Show Casters Scene
							</button>
						</div>
					</div>

					<!-- Corner Overlay & Scene Controls -->
					<div class="flow-box">
						<div class="flow-toolbar">
							<div class="flow-toggles">
								<button
									class="btn"
									class:active-toggle={sync.state.casters.cornerEnabled}
									onclick={() =>
										sync.update((d) => {
											d.casters.cornerEnabled = !d.casters.cornerEnabled;
										})}
								>
									Corner Overlay: {sync.state.casters.cornerEnabled ? 'On' : 'Off'}
								</button>
							</div>
						</div>

						<div class="corner-scene-list">
							{#each SCENES.filter((s) => s.id !== 'casters') as sc (sc.id)}
								{@const isShown = sync.state.casters.cornerScenes.includes(sc.id)}
								{@const isLive = sync.state.scene === sc.id}
								{@const fixedSpot = getFixedCasterSpot(sc.id)}
								<div class="corner-scene-row" class:is-live={isLive} class:is-hidden={!isShown}>
									<button
										class="act-btn"
										class:selected={isShown}
										onclick={() => toggleCornerOverlayScene('casters', sc.id)}
									>
										{isShown ? 'On' : 'Off'}
									</button>

									<div class="corner-scene-name">
										<strong>{sc.label}</strong>
										{#if isLive}
											<span class="mini-tag pick">Live</span>
										{/if}
									</div>

									<span class="mini-tag">{fixedSpot.label}</span>
								</div>
							{/each}
						</div>

						<p class="muted">
							Locked to each scene's fixed non-overlapping spot on the 1920×1080 canvas with a universal 360px footprint for 1 or 2 casters.
						</p>
					</div>

					<!-- Live BeatKhana! Casters Roster -->
					<div class="history-box">
						<div class="panel-head" style="margin-bottom: 10px;">
							<span class="field-label">
								BeatKhana! Casters Roster ({liveVc.members.length})
							</span>
							<div class="head-actions">
								<button
									class="btn"
									onclick={() =>
										sync.update((d) => {
											d.casters.slot1UserId = null;
											d.casters.slot2UserId = null;
										})}
								>
									Auto Slots
								</button>
								<button
									class="btn"
									onclick={() =>
										sync.update((d) => {
											const tmp = d.casters.slot1UserId;
											d.casters.slot1UserId = d.casters.slot2UserId;
											d.casters.slot2UserId = tmp;
										})}
								>
									Swap Slot 1 / 2
								</button>
							</div>
						</div>

						{#if liveVc.members.length === 0}
							<p class="muted">
								No casters reported yet — enable BeatKhana! Live Mode on a match with a Casters Channel or assigned casters.
							</p>
						{:else}
							<div class="history-list">
								{#each liveVc.members as m (m.id)}
									{@const isExcluded = sync.state.casters.excludedUserIds.includes(m.id)}
									{@const isSlot1 = sync.state.casters.slot1UserId === m.id}
									{@const isSlot2 = sync.state.casters.slot2UserId === m.id}
									<div class="history-row">
										<img src={m.avatarUrl || DEFAULT_FALLBACK_AVATAR} alt={m.displayName} class="caster-roster-avatar" class:speaking={m.speaking} />
										<strong class="history-map">{m.displayName}</strong>
										{#if m.speaking}
											<span class="mini-tag pick">Speaking</span>
										{:else if m.selfMute || m.serverMute}
											<span class="mini-tag ban">Muted</span>
										{:else}
											<span class="mini-tag">Silent</span>
										{/if}
										<button
											class="act-btn"
											class:selected={isSlot1}
											onclick={() => assignCasterSlot(1, m.id)}
										>
											{isSlot1 ? 'Slot 1 ✓' : 'Slot 1'}
										</button>
										<button
											class="act-btn"
											class:selected={isSlot2}
											onclick={() => assignCasterSlot(2, m.id)}
										>
											{isSlot2 ? 'Slot 2 ✓' : 'Slot 2'}
										</button>
										<button
											class="act-btn"
											class:ban={isExcluded}
											onclick={() => toggleExcludeCaster(m.id)}
										>
											{isExcluded ? 'Hidden' : 'Hide'}
										</button>
									</div>
								{/each}
							</div>
						{/if}
					</div>

					<!-- Casters Scene Copy -->
					<div class="grid-2">
						<label class="field">
							<span>Casters Scene Headline</span>
							<input
								type="text"
								value={sync.state.casters.headline}
								oninput={(e) => {
									const v = (e.target as HTMLInputElement).value;
									sync.update((d) => {
										d.casters.headline = v;
									});
								}}
							/>
						</label>

						<label class="field">
							<span>Casters Scene Subtitle</span>
							<input
								type="text"
								value={sync.state.casters.subtitle}
								oninput={(e) => {
									const v = (e.target as HTMLInputElement).value;
									sync.update((d) => {
										d.casters.subtitle = v;
									});
								}}
							/>
						</label>
					</div>

					<!-- Discord Protect Announcer Bot -->
					<div class="history-box" style="margin-top: 14px;">
						<div class="panel-head" style="margin-bottom: 10px;">
							<div>
								<span class="field-label">Discord Protect Announcer (Saba Cup Bot)</span>
								<p class="muted" style="margin-top: 4px;">
									Posts <code>&lt;Player&gt; Protected &lt;Map Name&gt; (&lt;Map Code&gt;)</code> to Discord whenever you Protect a map.
								</p>
							</div>
							{#if discordChannelStatus}
								<span class="mini-tag" class:pick={discordChannelStatus.ok} class:ban={!discordChannelStatus.ok}>
									{discordChannelStatus.ok
										? `Verified #${discordChannelStatus.channelName}`
										: discordChannelStatus.error ?? 'Error'}
								</span>
							{/if}
						</div>

						<div class="grid-2">
							<label class="field">
								<span>Protect Text Channel ID</span>
								<input
									type="text"
									placeholder="Discord Text Channel ID"
									bind:value={discordChannelId}
								/>
							</label>

							<label class="field">
								<span>
									Bot Token {discordHasToken ? `(saved: ${discordTokenMasked})` : ''}
								</span>
								<input
									type="password"
									placeholder={discordHasToken ? 'Leave blank to keep saved token' : 'Paste Discord Bot Token'}
									bind:value={discordBotTokenInput}
								/>
							</label>
						</div>

						<div class="head-actions" style="margin-top: 12px;">
							<button
								class="btn"
								class:active-toggle={discordEnabled}
								onclick={() => (discordEnabled = !discordEnabled)}
							>
								Protect Bot: {discordEnabled ? 'On' : 'Off'}
							</button>
							<button
								class="btn primary"
								disabled={savingDiscordCreds}
								onclick={() => saveDiscordConfig('save')}
							>
								{savingDiscordCreds ? 'Saving...' : 'Save Config'}
							</button>
							<button
								class="btn"
								disabled={savingDiscordCreds}
								onclick={() => saveDiscordConfig('verify')}
							>
								Verify Channel
							</button>
						</div>
					</div>
				</div>
			{/if}

			<!-- TAB 8: SPOTIFY NOW PLAYING -->
			{#if activeTab === 'spotify'}
				{@const liveSp = sync.spotifyLive}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">Spotify Now Playing</h2>
							<p class="muted">
								Server-side Official Spotify Web API poller with per-scene corner positioning on the 1920×1080 overlay.
							</p>
						</div>
						<div class="head-actions">
							<div class="conn-pill" class:online={liveSp.status === 'playing'}>
								<span class="conn-dot"></span>
								<span>
									{liveSp.status === 'playing'
										? `Playing${liveSp.accountName ? ` (${liveSp.accountName})` : ''}`
										: liveSp.status === 'paused'
											? 'Paused'
											: liveSp.status === 'idle'
												? 'Spotify Idle'
												: liveSp.status === 'error'
													? 'Spotify Error'
													: liveSp.connected
														? 'Connected'
														: 'Not Connected'}
								</span>
							</div>
							<button
								class="btn"
								disabled={savingSpotify || !spotifyHasRefreshToken}
								onclick={() => saveSpotifyConfig('poll')}
							>
								{savingSpotify ? 'Polling...' : 'Poll Now'}
							</button>
						</div>
					</div>

					<!-- Live Track Readout -->
					<div class="history-box">
						<div class="panel-head" style="margin-bottom: 8px;">
							<span class="field-label">Current Playback</span>
							{#if liveSp.track || liveSp.autoPaused}
								<div class="head-actions">
									{#if liveSp.autoPaused}
										<span class="mini-tag">Auto-paused</span>
									{/if}
									{#if liveSp.track}
										<span class="mini-tag" class:pick={liveSp.track.isPlaying}>
											{liveSp.track.isPlaying ? 'Playing' : 'Paused'}
										</span>
									{/if}
								</div>
							{/if}
						</div>

						{#if liveSp.track}
							<div class="spotify-live-strip">
								{#if liveSp.track.albumArtUrl}
									<img
										src={liveSp.track.albumArtUrl}
										alt={liveSp.track.title}
										class="spotify-live-cover"
									/>
								{/if}
								<div class="spotify-track-meta">
									<strong>{liveSp.track.title}</strong>
									<span class="muted">
										{liveSp.track.artists} ({formatSpotifyMs(liveSp.track.progressMs)} / {formatSpotifyMs(liveSp.track.durationMs)})
									</span>
								</div>
							</div>
						{:else if liveSp.error}
							<p class="muted">{liveSp.error}</p>
						{:else}
							<p class="muted">
								{liveSp.connected
									? 'No active track detected on Spotify right now.'
									: 'Connect your Spotify Premium account below to display live playback.'}
							</p>
						{/if}
					</div>

					<!-- Corner Overlay & Scene Controls (matches Casters Corner) -->
					<div class="flow-box">
						<div class="flow-toolbar">
							<div class="flow-toggles">
								<button
									class="btn"
									class:active-toggle={sync.state.spotify.cornerEnabled}
									onclick={() =>
										sync.update((d) => {
											d.spotify.cornerEnabled = !d.spotify.cornerEnabled;
										})}
								>
									Corner Overlay: {sync.state.spotify.cornerEnabled ? 'On' : 'Off'}
								</button>

								<button
									class="btn"
									class:active-toggle={sync.state.spotify.hideWhenPaused}
									onclick={() =>
										sync.update((d) => {
											d.spotify.hideWhenPaused = !d.spotify.hideWhenPaused;
										})}
								>
									Hide When Paused: {sync.state.spotify.hideWhenPaused ? 'On' : 'Off'}
								</button>

								<button
									class="btn"
									class:active-toggle={sync.state.spotify.showAlbumArt !== false}
									onclick={() =>
										sync.update((d) => {
											d.spotify.showAlbumArt = !(d.spotify.showAlbumArt !== false);
										})}
								>
									Album Art: {sync.state.spotify.showAlbumArt !== false ? 'On' : 'Off'}
								</button>

								<button
									class="btn"
									class:active-toggle={sync.state.spotify.autoPauseOnInactiveScene !== false}
									onclick={() =>
										sync.update((d) => {
											d.spotify.autoPauseOnInactiveScene = !(
												d.spotify.autoPauseOnInactiveScene !== false
											);
										})}
								>
									Auto-Pause: {sync.state.spotify.autoPauseOnInactiveScene !== false ? 'On' : 'Off'}
								</button>

								<button
									class="btn"
									class:active-toggle={sync.state.spotify.autoResumeOnActiveScene !== false}
									onclick={() =>
										sync.update((d) => {
											d.spotify.autoResumeOnActiveScene = !(
												d.spotify.autoResumeOnActiveScene !== false
											);
										})}
								>
									Auto-Resume: {sync.state.spotify.autoResumeOnActiveScene !== false ? 'On' : 'Off'}
								</button>

								<button
									class="btn"
									class:active-toggle={sync.state.spotify.previewSample}
									onclick={() =>
										sync.update((d) => {
											d.spotify.previewSample = !d.spotify.previewSample;
										})}
								>
									Preview Sample Track: {sync.state.spotify.previewSample ? 'On' : 'Off'}
								</button>

								<button class="btn" onclick={() => resetAllCornerOverlayLayouts('spotify')}>
									Reset All Positions
								</button>
							</div>
						</div>

						{@render cornerSceneList('spotify', SCENES)}

						<p class="muted">
							Each scene stores its own anchor and pixel offsets on the 1920×1080 stage (X/Y are edge margins, or horizontal nudge from center for Center anchors).
						</p>
					</div>

					<!-- Official Spotify App Credentials & OAuth -->
					<div class="bk-auth-box">
						<div class="panel-head" style="margin-bottom: 10px;">
							<div>
								<span class="field-label">Spotify Developer App (OAuth 2.0)</span>
								<p class="muted" style="margin-top: 4px;">
									Stored in <code>spotify.config.json</code> (0600) on the server only.
								</p>
							</div>
							{#if spotifyAccountName}
								<span class="mini-tag pick">Account: {spotifyAccountName}</span>
							{/if}
						</div>

						<div class="grid-2">
							<label class="field">
								<span>Client ID</span>
								<input
									type="text"
									placeholder="Spotify App Client ID"
									bind:value={spotifyClientId}
								/>
							</label>

							<label class="field">
								<span>
									Client Secret {spotifyHasClientSecret ? `(saved: ${spotifySecretMasked})` : ''}
								</span>
								<input
									type="password"
									placeholder={spotifyHasClientSecret ? 'Leave blank to keep saved secret' : 'Paste Spotify Client Secret'}
									bind:value={spotifyClientSecretInput}
								/>
							</label>
						</div>

						<div class="field" style="margin-top: 10px;">
							<span>Redirect URI (register this exact URL in Spotify Dashboard)</span>
							<div class="head-actions">
								<input
									type="text"
									style="flex: 1; min-width: 240px;"
									placeholder={spotifySuggestedRedirectUri || 'http://127.0.0.1:3000/api/spotify/callback'}
									bind:value={spotifyRedirectUri}
								/>
								<button
									class="btn"
									type="button"
									onclick={() => (spotifyRedirectUri = spotifySuggestedRedirectUri)}
								>
									Use Suggested
								</button>
								<button class="btn" type="button" onclick={copySpotifyRedirectUri}>
									Copy URI
								</button>
							</div>
							<p class="muted" style="margin-top: 4px;">
								Spotify rejects <code>localhost</code>. Use an <code>https://</code> domain or loopback <code>http://127.0.0.1:...</code>.
							</p>
						</div>

						<div class="head-actions" style="margin-top: 12px;">
							<button
								class="btn"
								class:active-toggle={spotifyEnabled}
								onclick={() => (spotifyEnabled = !spotifyEnabled)}
							>
								Polling: {spotifyEnabled ? 'On' : 'Off'}
							</button>
							<button
								class="btn"
								disabled={savingSpotify}
								onclick={() => saveSpotifyConfig('save')}
							>
								{savingSpotify ? 'Saving...' : 'Save Credentials'}
							</button>
							<button
								class="btn primary"
								disabled={connectingSpotify}
								onclick={connectSpotifyAccount}
							>
								{connectingSpotify
									? 'Redirecting...'
									: spotifyHasRefreshToken
										? 'Reconnect Spotify'
										: 'Connect Spotify Account'}
							</button>
							{#if spotifyHasRefreshToken}
								<button
									class="btn danger"
									disabled={savingSpotify}
									onclick={() => saveSpotifyConfig('disconnect')}
								>
									Disconnect
								</button>
							{/if}
							<button
								class="btn"
								type="button"
								onclick={() => (showSpotifyManual = !showSpotifyManual)}
							>
								{showSpotifyManual ? 'Hide Manual Code' : 'Manual Code'}
							</button>
						</div>

						{#if spotifyHasRefreshToken && !spotifyHasPlaybackControl}
							<p class="muted" style="margin-top: 10px;">
								Click <strong>Reconnect Spotify</strong> once to grant playback control for Auto-Pause / Auto-Resume.
							</p>
						{/if}

						{#if showSpotifyManual}
							<div class="field" style="margin-top: 12px;">
								<span>Paste Redirected Callback URL or Code</span>
								<div class="head-actions">
									<input
										type="text"
										style="flex: 1; min-width: 240px;"
										placeholder="http://127.0.0.1:3000/api/spotify/callback?code=..."
										bind:value={manualSpotifyCode}
									/>
									<button
										class="btn primary"
										disabled={connectingSpotify || !manualSpotifyCode.trim()}
										onclick={submitManualSpotifyCode}
									>
										Complete Auth
									</button>
								</div>
							</div>
						{/if}
					</div>
				</div>
			{/if}
		</div>

		<!-- Live 16:9 Embedded Broadcast Monitor -->
		{#if showLivePreview}
			<aside class="monitor-column">
				<div class="monitor-head">
					<span class="display">Program Output</span>
					<span class="monitor-scene">{sync.state.scene}</span>
				</div>
				<div class="monitor-frame">
					<iframe src="/overlay?monitor=1" title="Live BSSC Overlay Preview"></iframe>
				</div>
				<div class="monitor-foot">
					<span>1920 × 1080 / Live WebSocket mirror</span>
					<a href="/overlay" target="_blank" rel="noreferrer">Pop out</a>
				</div>
			</aside>
		{/if}
	</div>

	{#if statusToast}
		<div class="toast">{statusToast}</div>
	{/if}
</div>

<style>
	.desk {
		min-height: 100vh;
		background: #000000;
		color: #ffffff;
		display: flex;
		flex-direction: column;
	}

	/* Header */
	.desk-header {
		padding: 16px 28px;
		border-bottom: 2px solid #ffffff;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		flex-wrap: wrap;
	}

	.desk-brand {
		display: flex;
		align-items: center;
		gap: 14px;
	}

	.brand-mark {
		width: 44px;
		height: 44px;
		background: #ffffff;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.brand-mark img {
		width: 32px;
		height: auto;
	}

	.brand-title {
		font-size: 18px;
		font-weight: 900;
		line-height: 1.1;
	}

	.brand-sub {
		font-size: 13px;
		color: var(--ink-muted);
	}

	.desk-actions {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}

	.conn-pill {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		padding: 7px 12px;
		border: 1.5px solid rgba(255, 255, 255, 0.3);
		font-size: 13px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	.conn-dot {
		width: 8px;
		height: 8px;
		background: var(--accent-ban);
	}

	.conn-pill.online {
		border-color: var(--accent-pick);
		color: #ffffff;
	}

	.conn-pill.online .conn-dot {
		background: var(--accent-pick);
	}

	/* Buttons & Inputs */
	.btn {
		appearance: none;
		background: #0d0d0d;
		color: #ffffff;
		border: 1.5px solid rgba(255, 255, 255, 0.36);
		padding: 8px 14px;
		font-family: var(--font-body);
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
		text-decoration: none;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		transition:
			background 140ms ease,
			border-color 140ms ease,
			color 140ms ease;
	}

	.btn:hover:not(:disabled) {
		background: #1c1c1c;
		border-color: var(--line-strong);
	}

	.btn:focus-visible,
	.scene-btn:focus-visible {
		outline: 2px solid var(--line-strong);
		outline-offset: 2px;
	}

	.btn:active:not(:disabled) {
		transform: translateY(1px);
	}

	.btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.btn.primary {
		background: #ffffff;
		color: #000000;
		border-color: #ffffff;
	}

	.btn.primary:hover {
		background: #e4e4e4;
	}

	.btn.danger {
		border-color: rgba(184, 50, 50, 0.7);
		color: #f08a8a;
	}

	.btn.danger:hover {
		background: var(--accent-ban);
		color: #ffffff;
		border-color: var(--accent-ban);
	}

	.btn.active-toggle {
		background: #ffffff;
		color: #000000;
		border-color: #ffffff;
	}

	.file-btn {
		cursor: pointer;
	}

	/* Switcher Bar */
	.switcher-bar {
		padding: 14px 28px;
		border-bottom: 1.5px solid rgba(255, 255, 255, 0.22);
		background: #080808;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		flex-wrap: wrap;
	}

	.scene-buttons {
		display: flex;
		gap: 10px;
		flex-wrap: wrap;
	}

	.scene-btn {
		appearance: none;
		background: #000000;
		color: #ffffff;
		border: 2px solid rgba(255, 255, 255, 0.32);
		padding: 10px 18px;
		display: flex;
		align-items: center;
		gap: 10px;
		cursor: pointer;
		transition:
			background 140ms ease,
			border-color 140ms ease,
			color 140ms ease;
	}

	.scene-btn:hover {
		border-color: #ffffff;
	}

	.scene-btn.active {
		background: #ffffff;
		color: #000000;
		border-color: #ffffff;
	}

	.scene-key {
		font-size: 11px;
		font-weight: 700;
		padding: 2px 6px;
		border: 1px solid currentColor;
		opacity: 0.65;
	}

	.scene-name {
		font-size: 14px;
		font-weight: 700;
	}

	.transition-controls {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.inline-field {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 13px;
		color: var(--ink-secondary);
	}

	/* Workspace */
	.workspace {
		flex: 1;
		padding: 24px 28px;
		display: grid;
		grid-template-columns: 1fr;
		gap: 24px;
		align-items: start;
	}

	.workspace.with-preview {
		grid-template-columns: minmax(0, 1fr) 520px;
	}

	@media (max-width: 1280px) {
		.workspace.with-preview {
			grid-template-columns: 1fr;
		}
	}

	/* Tabs */
	.tab-bar {
		display: flex;
		gap: 6px;
		margin-bottom: 16px;
		border-bottom: 1.5px solid rgba(255, 255, 255, 0.24);
		padding-bottom: 10px;
		flex-wrap: wrap;
	}

	.tab-bar button {
		appearance: none;
		background: transparent;
		color: var(--ink-secondary);
		border: 1.5px solid transparent;
		padding: 8px 16px;
		font-family: var(--font-body);
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
	}

	.tab-bar button:hover {
		color: #ffffff;
		border-color: rgba(255, 255, 255, 0.3);
	}

	.tab-bar button.active {
		background: #ffffff;
		color: #000000;
		border-color: #ffffff;
	}

	/* Panel */
	.panel {
		background: #0a0a0a;
		border: 1.5px solid rgba(255, 255, 255, 0.26);
		padding: 22px;
		display: flex;
		flex-direction: column;
		gap: 20px;
	}

	.panel-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 16px;
		flex-wrap: wrap;
		padding-bottom: 16px;
		border-bottom: 1px solid rgba(255, 255, 255, 0.16);
	}

	.panel-head h2 {
		font-size: 18px;
		font-weight: 700;
	}

	.muted {
		margin-top: 4px;
		font-size: 13px;
		color: var(--ink-muted);
	}

	.head-actions {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}

	/* Match Flow Box */
	.flow-box {
		border-top: 1px solid var(--line-subtle);
		padding-top: 16px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.flow-toolbar {
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}

	.flow-select-field {
		flex: 1;
		min-width: 260px;
	}

	.flow-toggles {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}

	.flow-timeline {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
		gap: 8px;
	}

	.step-chip {
		border: 1.5px solid rgba(255, 255, 255, 0.2);
		background: #0b0b0b;
		padding: 8px 10px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		border-top-width: 3px;
	}

	.step-chip.p1 {
		border-top-color: var(--accent-p1);
	}

	.step-chip.p2 {
		border-top-color: var(--accent-p2);
	}

	.step-chip.tb {
		border-top-color: #ffffff;
	}

	.step-chip.done {
		opacity: 0.62;
	}

	.step-chip.active {
		background: #ffffff;
		color: #000000;
		border-color: #ffffff;
	}

	.step-chip.active.protect {
		border-top-color: var(--accent-protect);
	}

	.step-chip.active.ban {
		border-top-color: var(--accent-ban);
	}

	.step-chip.active.pick {
		border-top-color: var(--accent-pick);
	}

	.step-chip-top {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		font-weight: 700;
	}

	.step-idx {
		font-size: 11px;
		opacity: 0.6;
	}

	.step-name {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.step-chosen {
		font-size: 11px;
		color: var(--ink-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.step-now {
		font-size: 11px;
		font-weight: 700;
		color: #000000;
		opacity: 0.72;
	}

	.flow-editor {
		border-top: 1px solid rgba(255, 255, 255, 0.16);
		padding-top: 14px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.editor-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}

	.add-step-row {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}

	.editor-list {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(185px, 1fr));
		gap: 6px;
	}

	.editor-row {
		display: flex;
		align-items: center;
		gap: 8px;
		border: 1px solid rgba(255, 255, 255, 0.2);
		padding: 6px 8px;
		background: #0a0a0a;
		font-size: 12px;
	}

	.editor-step-label {
		flex: 1;
		font-weight: 600;
	}

	.editor-row-btns {
		display: flex;
		gap: 3px;
	}

	.row-flow-action {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
	}

	.guided-btn {
		appearance: none;
		padding: 9px 14px;
		font-family: var(--font-body);
		font-size: 13px;
		font-weight: 700;
		border: 2px solid #ffffff;
		background: #ffffff;
		color: #000000;
		cursor: pointer;
		white-space: nowrap;
	}

	.guided-btn.protect {
		background: var(--accent-protect);
		border-color: var(--accent-protect);
		color: #000000;
	}

	.guided-btn.ban {
		background: var(--accent-ban);
		border-color: var(--accent-ban);
		color: #ffffff;
	}

	.guided-btn.pick {
		background: var(--accent-pick);
		border-color: var(--accent-pick);
		color: #ffffff;
	}

	.guided-btn:disabled {
		background: #121212;
		border-color: rgba(255, 255, 255, 0.2);
		color: var(--ink-muted);
		cursor: not-allowed;
	}

	.flow-done-tag {
		font-size: 12px;
		font-weight: 700;
		padding: 6px 10px;
		border: 1px solid rgba(255, 255, 255, 0.3);
		color: var(--ink-secondary);
	}

	.field-label {
		font-size: 13px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	/* Map List */
	.map-list {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.map-row {
		border: 1.5px solid rgba(255, 255, 255, 0.22);
		background: #000000;
		padding: 12px;
		display: grid;
		grid-template-columns: 60px 1fr auto;
		gap: 14px;
		align-items: center;
	}

	@media (max-width: 720px) {
		.map-row {
			grid-template-columns: 60px 1fr;
		}
		.row-flow-action {
			grid-column: 1 / -1;
		}
	}

	.map-row.is-protected {
		border-color: var(--accent-protect);
	}

	.map-row.is-picked {
		border-color: #ffffff;
		background: #101010;
	}

	.map-row.is-banned {
		border-color: rgba(184, 50, 50, 0.6);
		opacity: 0.72;
	}

	.row-cover {
		width: 60px;
		height: 60px;
		object-fit: cover;
		border: 1px solid rgba(255, 255, 255, 0.4);
	}

	.row-info {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
	}

	.row-title {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		font-size: 15px;
	}

	.row-sub {
		font-size: 12px;
		color: var(--ink-muted);
	}

	.mini-tag {
		font-size: 11px;
		font-weight: 700;
		padding: 2px 7px;
		border: 1px solid rgba(255, 255, 255, 0.35);
		color: #ffffff;
	}

	.mini-tag.gold {
		border-color: var(--accent-protect);
		color: #f2cf7e;
	}

	.mini-tag.pick {
		background: var(--accent-pick);
		border-color: var(--accent-pick);
	}

	.mini-tag.ban {
		background: var(--accent-ban);
		border-color: var(--accent-ban);
	}

	.mini-tag.tb {
		background: #ffffff;
		color: #000000;
	}

	.mini-tag.mod {
		background: #ffffff;
		color: #000000;
		border-color: #ffffff;
	}

	.map-meta-editor {
		grid-column: 1 / -1;
		border-top: 1px solid rgba(255, 255, 255, 0.16);
		padding-top: 10px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.mods-picker {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}

	.mods-label {
		font-size: 12px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	.mods-chips {
		display: flex;
		gap: 5px;
		flex-wrap: wrap;
	}

	.mod-chip {
		min-width: 38px;
		text-align: center;
	}

	.row-controls {
		grid-column: 1 / -1;
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		padding-top: 8px;
		border-top: 1px solid rgba(255, 255, 255, 0.12);
	}

	.btn-group {
		display: flex;
		gap: 4px;
	}

	.act-btn {
		appearance: none;
		background: #0e0e0e;
		color: var(--ink-secondary);
		border: 1px solid rgba(255, 255, 255, 0.25);
		padding: 5px 10px;
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
	}

	.act-btn:hover {
		color: #ffffff;
		border-color: #ffffff;
	}

	.act-btn.gold.selected {
		background: var(--accent-protect);
		color: #000000;
		border-color: var(--accent-protect);
	}

	.act-btn.pick.selected {
		background: var(--accent-pick);
		color: #ffffff;
		border-color: var(--accent-pick);
	}

	.act-btn.ban.selected {
		background: var(--accent-ban);
		color: #ffffff;
		border-color: var(--accent-ban);
	}

	.act-btn.selected {
		background: #ffffff;
		color: #000000;
		border-color: #ffffff;
	}

	/* Forms */
	.grid-2 {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 14px;
	}

	.grid-3 {
		display: grid;
		grid-template-columns: 1fr 1fr 1fr;
		gap: 14px;
	}

	.players-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 16px;
	}

	@media (max-width: 820px) {
		.players-grid,
		.grid-2,
		.grid-3 {
			grid-template-columns: 1fr;
		}
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: 6px;
		font-size: 13px;
		color: var(--ink-secondary);
	}

	input[type='text'],
	input[type='number'],
	select {
		background: #000000;
		color: #ffffff;
		border: 1.5px solid rgba(255, 255, 255, 0.3);
		padding: 8px 10px;
		font-family: var(--font-body);
		font-size: 14px;
	}

	input:focus-visible,
	select:focus-visible {
		outline: 2px solid var(--line-strong);
		outline-offset: 1px;
		border-color: var(--line-strong);
	}

	.player-editor {
		border-top: 1px solid var(--line-subtle);
		padding-top: 16px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.player-editor.p1 {
		border-top: 4px solid var(--accent-p1);
	}

	.player-editor.p2 {
		border-top: 4px solid var(--accent-p2);
	}

	.pe-head {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.pe-avatar {
		width: 48px;
		height: 48px;
		object-fit: cover;
		border: 1.5px solid #ffffff;
	}

	.pe-title {
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.pe-meta-line {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.pe-side {
		font-size: 12px;
		font-weight: 700;
	}

	.p1-label {
		color: #e66b77;
	}

	.p2-label {
		color: #6b9ee6;
	}

	.score-stepper {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.step-val {
		font-size: 22px;
		font-weight: 900;
		min-width: 28px;
		text-align: center;
	}

	.lookup-row {
		display: flex;
		gap: 8px;
	}

	.lookup-row input {
		flex: 1;
	}

	/* Waiting & Preview helpers */
	.countdown-controls {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.preset-row,
	.playback-bar,
	.push-bar {
		display: flex;
		gap: 10px;
		flex-wrap: wrap;
	}

	.custom-cd {
		display: flex;
		align-items: flex-end;
		gap: 12px;
		flex-wrap: wrap;
	}

	.history-box {
		border-top: 1px solid rgba(255, 255, 255, 0.16);
		padding-top: 16px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.history-list {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.history-row {
		display: flex;
		align-items: center;
		gap: 10px;
		border: 1px solid rgba(255, 255, 255, 0.2);
		background: #000000;
		padding: 8px 12px;
		font-size: 13px;
	}

	.history-map {
		flex: 1;
		min-width: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.history-scores {
		color: var(--ink-secondary);
		white-space: nowrap;
	}

	.bk-status-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 12px;
	}

	.bk-status-card {
		border: 1.5px solid rgba(255, 255, 255, 0.24);
		background: #000000;
		padding: 12px 14px;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.bk-status-card.ok {
		border-color: var(--accent-pick);
	}

	.bk-status-card.err {
		border-color: var(--accent-ban);
	}

	.bk-k {
		font-size: 12px;
		color: var(--ink-muted);
	}

	.bk-v {
		font-size: 13px;
		color: #ffffff;
	}

	.bk-auth-box {
		border-top: 1px solid var(--line-subtle);
		padding-top: 16px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	input[type='password'] {
		background: var(--bg-ground);
		color: var(--ink-primary);
		border: 1.5px solid var(--line-mid);
		padding: 8px 10px;
		font-family: var(--font-body);
		font-size: 14px;
	}

	.empty-box {
		border: 1.5px dashed rgba(255, 255, 255, 0.28);
		padding: 16px;
		font-size: 13px;
		color: var(--ink-secondary);
		line-height: 1.5;
	}

	.check-field {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		font-size: 13px;
		color: #ffffff;
		cursor: pointer;
	}

	code {
		background: rgba(255, 255, 255, 0.14);
		padding: 1px 6px;
		color: #ffffff;
	}

	/* Monitor */
	.monitor-column {
		border: 2px solid #ffffff;
		background: #080808;
		position: sticky;
		top: 20px;
	}

	.monitor-head {
		padding: 12px 16px;
		border-bottom: 1.5px solid rgba(255, 255, 255, 0.24);
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 14px;
		font-weight: 700;
	}

	.monitor-scene {
		background: #ffffff;
		color: #000000;
		font-size: 12px;
		font-weight: 700;
		padding: 2px 8px;
		text-transform: uppercase;
	}

	.monitor-frame {
		width: 100%;
		aspect-ratio: 16 / 9;
		background: #000000;
		overflow: hidden;
	}

	.monitor-frame iframe {
		width: 100%;
		height: 100%;
		border: 0;
		display: block;
	}

	.monitor-foot {
		padding: 10px 16px;
		border-top: 1px solid rgba(255, 255, 255, 0.2);
		display: flex;
		justify-content: space-between;
		font-size: 12px;
		color: var(--ink-muted);
	}

	.monitor-foot a {
		color: #ffffff;
		text-decoration: none;
		font-weight: 600;
	}

	.toast {
		position: fixed;
		bottom: 24px;
		right: 24px;
		background: #ffffff;
		color: #000000;
		padding: 12px 20px;
		font-size: 14px;
		font-weight: 700;
		border: 2px solid #000000;
		box-shadow: 0 0 0 2px #ffffff;
		z-index: 200;
	}

	.caster-roster-avatar {
		width: 30px;
		height: 30px;
		object-fit: cover;
		border: 1.5px solid rgba(255, 255, 255, 0.25);
		filter: grayscale(100%) brightness(0.55);
		flex-shrink: 0;
	}

	.caster-roster-avatar.speaking {
		border-color: #ffffff;
		filter: grayscale(0%) brightness(1);
	}

	.corner-scene-list {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.corner-scene-row {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
		border: 1px solid rgba(255, 255, 255, 0.2);
		background: #000000;
		padding: 8px 10px;
	}

	.corner-scene-row.is-live {
		border-color: #ffffff;
	}

	.corner-scene-row.is-hidden .corner-scene-controls {
		opacity: 0.45;
	}

	.corner-scene-name {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 140px;
		flex: 1;
		font-size: 13px;
		color: #ffffff;
	}

	.corner-scene-controls {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}

	.corner-select {
		background: #000000;
		color: #ffffff;
		border: 1px solid rgba(255, 255, 255, 0.3);
		padding: 5px 8px;
		font-size: 12px;
		font-family: inherit;
	}

	.corner-offset {
		display: flex;
		align-items: center;
		gap: 5px;
		border: 1px solid rgba(255, 255, 255, 0.3);
		background: #000000;
		padding: 0 6px;
		font-size: 11px;
		color: rgba(255, 255, 255, 0.7);
		font-variant-numeric: tabular-nums;
	}

	.corner-offset:focus-within {
		border-color: var(--line-strong);
		outline: 2px solid var(--line-strong);
		outline-offset: 2px;
	}

	.corner-offset input {
		width: 58px;
		background: transparent;
		border: none;
		color: var(--ink-primary);
		padding: 5px 2px;
		font-size: 12px;
		font-family: inherit;
		font-variant-numeric: tabular-nums;
		outline: none;
	}

	.spotify-live-strip {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.spotify-live-cover {
		width: 40px;
		height: 40px;
		object-fit: cover;
		border: 1px solid var(--line-mid);
		flex-shrink: 0;
		display: block;
	}

	.spotify-track-meta {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}

	.spotify-track-meta strong {
		font-size: 14px;
		color: var(--ink-primary);
	}

	.dyno-rolls-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		padding: 10px 14px;
		border: 1px solid var(--line-mid);
		background: var(--bg-ground);
	}

	.dyno-rolls-info {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}

	.dyno-roll-pill {
		font-size: 13px;
		padding: 3px 8px;
		border: 1px solid var(--line-subtle);
		background: var(--bg-plate);
	}

	.dyno-unmatched {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.dyno-unmatched-item {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		font-size: 13px;
		padding: 6px 10px;
		border: 1px dashed var(--line-mid);
		background: var(--bg-ground);
	}

	.cd-datetime {
		color-scheme: dark;
	}

	.live-break-pill {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		padding: 4px 8px 4px 12px;
		border: 1.5px solid var(--accent-p1);
		background: rgba(217, 56, 58, 0.16);
		font-size: 12px;
		font-weight: 800;
		color: #ffffff;
	}

	.lbp-dot {
		width: 8px;
		height: 8px;
		background: var(--accent-p1);
		flex-shrink: 0;
	}

	.pe-replay-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		padding: 8px 10px;
		border: 1px solid var(--line-subtle);
		background: var(--bg-ground);
	}

	.pe-replay-left {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.pe-replay-lbl {
		font-size: 12px;
		font-weight: 700;
		color: var(--ink-secondary);
	}

	.mini-stepper {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}

	.mini-step-val {
		min-width: 36px;
		text-align: center;
		font-size: 13px;
		font-weight: 800;
		color: #ffffff;
	}

	.pe-replay-actions {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.broadcast-ops-card {
		border: 1px solid var(--line-mid);
		background: var(--bg-ground);
		padding: 16px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.ops-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 14px;
		flex-wrap: wrap;
	}

	.ops-head h3 {
		font-size: 15px;
		margin: 0 0 4px;
	}

	.ops-sync-tag {
		font-size: 12px;
		font-weight: 700;
		padding: 4px 10px;
		border: 1px solid var(--line-mid);
		color: var(--ink-secondary);
		background: var(--bg-plate);
	}

	.ops-sync-tag.online {
		border-color: #ffffff;
		color: #ffffff;
	}

	.ops-grid {
		display: grid;
		grid-template-columns: 1.7fr 1fr;
		gap: 14px;
	}

	.ops-block {
		border: 1px solid var(--line-subtle);
		background: var(--bg-plate);
		padding: 12px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.ops-block-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}

	.ops-label {
		font-size: 13px;
		font-weight: 700;
		color: var(--ink-secondary);
	}

	.ops-presets,
	.ops-btn-row,
	.ops-active-btns {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}

	.btn.p1-tint {
		border-color: var(--accent-p1);
	}

	.btn.p2-tint {
		border-color: var(--accent-p2);
	}

	.ops-active-break {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		padding: 10px 12px;
		border: 1.5px solid #ffffff;
		background: #000000;
	}

	.ops-active-meta {
		display: flex;
		align-items: center;
		gap: 12px;
		font-size: 13px;
	}

	.ops-active-clock {
		font-size: 20px;
		font-weight: 900;
		color: #ffffff;
	}

	.ops-hint {
		font-size: 12px;
	}
</style>
