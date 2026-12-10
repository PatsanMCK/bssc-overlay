<script lang="ts">
	import { onMount } from 'svelte';
	import { browser } from '$app/environment';
	import { env } from '$env/dynamic/public';
	import { getCasterDockBay, MOCK_CASTERS_MEMBERS } from '$lib/casters';
	import {
		createDefaultSpotifyCornerLayouts,
		getDefaultSpotifyCornerLayout,
		resolveSpotifyCornerLayout
	} from '$lib/spotify';
	import { createOverlaySync } from '$lib/client/sync.svelte';
	import WinterCrystalIcon from '$lib/components/overlay/WinterCrystalIcon.svelte';
	import { cloneQualifiersMaps } from '$lib/defaultState';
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
	import { BEAT_SABER_MODIFIERS, DIFFICULTY_OPTIONS, toggleModifierList } from '$lib/modifiers';
	import {
		lightOptions,
		saberOptions,
		syncOptions,
		type ReplayLightMode,
		type ReplaySaberModel,
		type ReplaySyncKind
	} from '$lib/replayOptions';
	import {
		collectNumericIds,
		formatAcc,
		formatDifficulty,
		formatDuration,
		formatDurationMs as formatSpotifyMs
	} from '$lib/format';
	import { createBeatKhanaBridge } from '$lib/services/beatkhanaClient.svelte';
	import {
		DEFAULT_FALLBACK_AVATAR,
		applyBeatKhanaOverlayToState,
		emptyTelemetry,
		getTeamAvatarUrl,
		getTeamCountry,
		getTeamDisplayName,
		normalizeDiff,
		parseMatchStartTimeMs,
		resolveMatchSides,
		resolveSideSelectRolls,
		swapOverlaySides
	} from '$lib/services/beatkhanaProcessor';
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
	let showFlowEditor = $state(false);
	let showManualOverride = $state(false);
	let showBkAdvanced = $state(false);
	let editingMapId = $state<string | null>(null);
	let copiedUrl = $state(false);
	let statusToast = $state<string | null>(null);
	let toastTimer: ReturnType<typeof setTimeout> | null = null;
	let copiedUrlTimer: ReturnType<typeof setTimeout> | null = null;
	let initSyncTimer: ReturnType<typeof setInterval> | null = null;
	let disposed = false;

	const patchTimers = new Map<string, ReturnType<typeof setTimeout>>();
	const pendingPatches = new Map<string, (d: OverlayState) => void>();

	function flushPendingPatches() {
		if (pendingPatches.size === 0) return;
		const fns = [...pendingPatches.values()];
		for (const t of patchTimers.values()) clearTimeout(t);
		patchTimers.clear();
		pendingPatches.clear();
		sync.update((d) => {
			for (const fn of fns) fn(d);
		});
	}

	function patchDebounced(key: string, fn: (d: OverlayState) => void, delayMs = 70) {
		pendingPatches.set(key, fn);
		const prev = patchTimers.get(key);
		if (prev) clearTimeout(prev);
		patchTimers.set(
			key,
			setTimeout(() => {
				patchTimers.delete(key);
				const pending = pendingPatches.get(key);
				pendingPatches.delete(key);
				if (pending && !disposed) sync.update(pending);
			}, delayMs)
		);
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

	function selectActiveMap(d: OverlayState, mapId: string | null) {
		if (d.activeMapId !== mapId) {
			d.gameplay.p1Telemetry = emptyTelemetry();
			d.gameplay.p2Telemetry = emptyTelemetry();
		}
		d.activeMapId = mapId;
		d.preview.mapId = mapId;
		if (mapId) endMapId = mapId;
	}

	function resetDraftFields(d: OverlayState) {
		d.draftFlow.currentStepIndex = 0;
		d.draftFlow.bkMapActionCount = 0;
		d.draftFlow.manualProtectsDone = false;
		d.draftFlow.awaitingMapPlay = false;
		d.draftFlow.history = [];
		d.lastDraftEvent = null;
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
				target.globalRank = data.player.globalRank ?? target.globalRank;
				target.countryRank = data.player.countryRank ?? target.countryRank;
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
			if (telemetryFlushTimer) {
				clearTimeout(telemetryFlushTimer);
				telemetryFlushTimer = null;
			}
			pendingTelemetry = null;
			updateState((d) => {
				d.gameplay.p1Telemetry = emptyTelemetry();
				d.gameplay.p2Telemetry = emptyTelemetry();
			});
		},
		onTaMapHash: (hash) => {
			const matched = sync.state.maps.find((m) => m.hash.toUpperCase() === hash.toUpperCase());
			if (matched && sync.state.activeMapId !== matched.id) {
				updateState((d) => selectActiveMap(d, matched.id));
			}
		},
		onCastersUpdate: (live) => sync.publishCastersLive(live)
	});

	// Keep bkBridge swapSides synced across tabs
	$effect(() => {
		bkBridge.setSwapSides(Boolean(sync.state.beatkhana.swapSides));
	});

	let previewFiles = $state<PreviewFileInfo[]>([]);
	let loadingPreviews = $state(false);
	let playerQueries = $state<Record<PlayerSlot, string>>({ p1: '', p2: '' });
	let fetchingPlayer = $state<PlayerSlot | null>(null);
	let uploadingPool = $state(false);
	let cdMinutes = $state(5);
	let cdSeconds = $state(0);
	let cdTargetInput = $state('');

	// Map End editor local draft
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

	const effectiveFlowSteps = $derived(getEffectiveSteps(sync.state.draftFlow));
	const activeFlowStep = $derived(getCurrentStep(sync.state.draftFlow));
	const remainingManualProtects = $derived(
		countRemainingManualProtects(sync.state.draftFlow, sync.state.maps)
	);
	const hasLeadingProtects = $derived(sync.state.draftFlow.steps[0]?.action === 'protect');
	const isFlowComplete = $derived(
		effectiveFlowSteps.length > 0 && sync.state.draftFlow.currentStepIndex >= effectiveFlowSteps.length
	);

	let newStepActor = $state<PlayerSlot>('p1');
	let newStepAction = $state<DraftActionType>('pick');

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
		fetchingPlayer = slot;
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
					globalRank: data.player.globalRank,
					countryRank: data.player.countryRank,
					pp: data.player.pp
				});
			});
			notify(
				`Loaded ${data.player.name} from ${data.player.source === 'beatleader' ? 'BeatLeader' : 'ScoreSaber'}`
			);
		} catch {
			notify('Player lookup failed');
		} finally {
			if (!disposed) fetchingPlayer = null;
		}
	}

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
			img.close();
			applyAvatar(dataUrl);
		} catch {
			if (!file.type.startsWith('image/') || file.size > 256 * 1024) {
				notify('Image could not be resized and exceeds 256 KB limit');
				return;
			}
			const reader = new FileReader();
			reader.onload = () => {
				if (typeof reader.result === 'string' && !disposed) applyAvatar(reader.result);
			};
			reader.readAsDataURL(file);
		} finally {
			input.value = '';
		}
	}

	function swapPlayers() {
		++enrichSeq.p1;
		++enrichSeq.p2;
		updateState(swapOverlaySides);

		playerQueries = { p1: playerQueries.p2, p2: playerQueries.p1 };
		endForm = { p1: { ...endForm.p2 }, p2: { ...endForm.p1 } };
		if (endWinnerMode === 'p1') endWinnerMode = 'p2';
		else if (endWinnerMode === 'p2') endWinnerMode = 'p1';
		notify('Swapped Player 1 and Player 2');
	}

	function adjustScore(slot: PlayerSlot, delta: number) {
		updateState((d) => {
			d[slot].score = Math.max(0, Math.min(9, d[slot].score + delta));
		});
	}

	function toggleReplayAvailable(slot: PlayerSlot) {
		updateState((d) => {
			d[slot].replaysMax = 1;
			d[slot].replaysRemaining = (d[slot].replaysRemaining ?? 1) > 0 ? 0 : 1;
		});
	}

	function resetReplays() {
		updateState((d) => {
			for (const slot of ['p1', 'p2'] as const) {
				d[slot].replaysMax = 1;
				d[slot].replaysRemaining = 1;
			}
			d.gameplay.isReplay = false;
			d.gameplay.replaySide = null;
			d.gameplay.toBeatAccuracy = 0;
			d.gameplay.toBeatScore = 0;
		});
		notify('Reset replay availability for both players');
	}

	function triggerReplayCall(slot: PlayerSlot, consumeQuota = true) {
		const caller = sync.state[slot];
		const opponent = sync.state[slot === 'p1' ? 'p2' : 'p1'];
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
		const tick = setInterval(check, 250);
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
					d.breakTimeout = {
						active: true,
						guid: `local-tech-${now}`,
						kind: 'technical',
						callerSlot: null,
						callerName: 'Technical Break',
						callerAvatar: DEFAULT_FALLBACK_AVATAR,
						durationSeconds: 0,
						startedAtMs: now,
						endsAtMs: null,
						source: 'manual',
						calledByName: 'Operator'
					};
					d.draftFlow.bkTimeoutGuid = null;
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
				d.breakTimeout = {
					active: true,
					guid: `local-${now}`,
					kind: 'team',
					callerSlot: slot,
					callerName: label,
					callerAvatar: (slot ? d[slot].avatarUrl : null) ?? DEFAULT_FALLBACK_AVATAR,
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
		updateState((d) => {
			if (!d.breakTimeout.active || !d.breakTimeout.endsAtMs) return;
			d.breakTimeout.endsAtMs = Math.max(Date.now(), d.breakTimeout.endsAtMs) + extraSec * 1000;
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
				breakStatusHint = bkRes.syncedToBeatKhana
					? 'Ended on BeatKhana! (match:endTimeout)'
					: `Dismissed locally (BeatKhana!: ${bkRes.error ?? 'not synced'})`;
			}
			updateState((d) => {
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
		updateState((d) => {
			if (!d.beatkhana.enabled) {
				for (const m of d.maps) {
					Object.assign(m, { status: 'available', actionedBy: null, pickOrder: null, protectedBy: null, winner: null });
				}
				d.lastDraftEvent = null;
			}
			const { bkMatchGuid = null, bkFlowSignature = null, bkMapActionCount = 0 } = d.draftFlow;
			d.bestOf = preset.bestOf;
			d.draftFlow = {
				...createDraftFlowFromPreset(preset.id, d.draftFlow.flipped, d.draftFlow.autoTiebreaker),
				bkMatchGuid,
				bkFlowSignature,
				bkMapActionCount,
				manualProtectsDone: false
			};
			d.draftFlow.currentStepIndex = d.beatkhana.enabled
				? computeSyncedFlowStepIndex(d.draftFlow, d.maps)
				: 0;
		});
		notify(`Selected flow: ${preset.name}`);
	}

	function toggleFlipFlow() {
		updateState((d) => {
			d.draftFlow.flipped = !d.draftFlow.flipped;
		});
		notify(sync.state.draftFlow.flipped ? 'Flow flipped (P2 starts)' : 'Flow standard (P1 starts)');
	}

	function applyCurrentFlowStep(mapId: string) {
		const step = activeFlowStep;
		const targetMap = step ? sync.state.maps.find((m) => m.id === mapId) : null;
		if (!step || !targetMap) return;
		const check = canApplyStepToMap(step, targetMap);
		if (!check.ok) {
			notify(check.reason ?? 'Cannot apply step to this map');
			return;
		}

		updateState((d) => {
			const steps = getEffectiveSteps(d.draftFlow);
			const idx = d.draftFlow.currentStepIndex;
			const cur = steps[idx];
			const map = d.maps.find((m) => m.id === mapId);
			if (!cur || !map) return;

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

			let eventKind: 'protect' | 'ban' | 'pick' | 'tb' = 'pick';
			if (cur.action === 'protect') {
				map.protectedBy = cur.actor;
				eventKind = 'protect';
			} else if (cur.action === 'ban') {
				map.status = 'banned';
				map.actionedBy = cur.actor;
				map.pickOrder = null;
				eventKind = 'ban';
			} else if (cur.action === 'pick') {
				map.status = 'picked';
				map.actionedBy = cur.actor;
				map.pickOrder = d.maps.reduce((acc, m) => Math.max(acc, m.pickOrder ?? 0), 0) + 1;
				selectActiveMap(d, map.id);
				eventKind = 'pick';
			} else {
				for (const m of d.maps) {
					if (m.status === 'tiebreaker') {
						m.status = 'available';
						m.actionedBy = null;
					}
				}
				map.status = 'tiebreaker';
				map.actionedBy = null;
				map.pickOrder = null;
				selectActiveMap(d, map.id);
				eventKind = 'tb';
			}

			d.lastDraftEvent = {
				seq: (d.lastDraftEvent?.seq ?? 0) + 1,
				mapId: map.id,
				kind: eventKind,
				by: eventKind === 'tb' ? null : cur.actor
			};

			d.draftFlow.currentStepIndex = Math.max(idx + 1, computeSyncedFlowStepIndex(d.draftFlow, d.maps));
			d.draftFlow.awaitingMapPlay = cur.action === 'pick';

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

		if (step.action === 'protect') announceDiscordProtect(step.actor, targetMap);
	}

	function undoLastFlowStep() {
		if (sync.state.draftFlow.history.length === 0) return;
		updateState((d) => {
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
				if (last.action === 'protect') d.draftFlow.manualProtectsDone = false;
				d.draftFlow.currentStepIndex = last.stepIndex;
				return last;
			};

			const first = popOne();
			const last = first?.autoAssigned && d.draftFlow.history.length > 0 ? popOne() ?? first : first;
			d.draftFlow.awaitingMapPlay = false;

			if (last) {
				d.lastDraftEvent = {
					seq: (d.lastDraftEvent?.seq ?? 0) + 1,
					mapId: last.mapId,
					kind: 'clear',
					by: null
				};
				if (last.action === 'pick' || last.action === 'tiebreaker') {
					const picked = d.maps
						.filter((m) => m.status === 'picked')
						.sort((a, b) => (a.pickOrder ?? 0) - (b.pickOrder ?? 0));
					const fallback =
						picked[picked.length - 1] ?? d.maps.find((m) => m.status === 'tiebreaker') ?? d.maps[0];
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
		updateState((d) => {
			d.draftFlow.awaitingMapPlay = false;
		});
		notify('Map marked played — next draft step revealed');
	}

	function addCustomStep() {
		updateState((d) => {
			d.draftFlow.presetId = 'custom';
			d.draftFlow.flowName = 'Custom Match Flow';
			d.draftFlow.steps.push({
				action: newStepAction,
				actor: newStepAction === 'tiebreaker' ? null : newStepActor
			});
		});
	}

	function removeCustomStep(index: number) {
		updateState((d) => {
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
		updateState((d) => {
			d.draftFlow.presetId = 'custom';
			d.draftFlow.flowName = 'Custom Match Flow';
			const [item] = d.draftFlow.steps.splice(index, 1);
			d.draftFlow.steps.splice(target, 0, item);
			if (d.draftFlow.currentStepIndex === index) d.draftFlow.currentStepIndex = target;
			else if (d.draftFlow.currentStepIndex === target) d.draftFlow.currentStepIndex = index;
			d.draftFlow.history = d.draftFlow.history.map((h) =>
				h.stepIndex === index ? { ...h, stepIndex: target } : h.stepIndex === target ? { ...h, stepIndex: index } : h
			);
		});
	}

	function historyMapNameForStep(stepIdx: number): string | null {
		const entry = sync.state.draftFlow.history.find((h) => h.stepIndex === stepIdx);
		return entry ? sync.state.maps.find((m) => m.id === entry.mapId)?.songName ?? null : null;
	}

	// === DIFFICULTY, MODIFIERS & MANUAL OVERRIDES ===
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

	function reindexPickedMaps(maps: PoolMap[]) {
		maps
			.filter((m) => m.status === 'picked')
			.sort((a, b) => (a.pickOrder ?? 999) - (b.pickOrder ?? 999))
			.forEach((m, i) => {
				m.pickOrder = i + 1;
			});
	}

	function toggleProtect(mapId: string, slot: PlayerSlot) {
		let announcedMap: PoolMap | null = null;
		let announcedSlot: PlayerSlot | null = null;
		updateState((d) => {
			const map = d.maps.find((m) => m.id === mapId);
			if (!map) return;
			if (map.protectedBy === slot) {
				map.protectedBy = null;
				d.draftFlow.manualProtectsDone = false;
			} else {
				map.protectedBy = slot;
				announcedMap = { ...map };
				announcedSlot = slot;
				if (map.status === 'banned') {
					map.status = 'available';
					map.actionedBy = null;
				}
			}
			d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
			d.lastDraftEvent = {
				seq: (d.lastDraftEvent?.seq ?? 0) + 1,
				mapId,
				kind: map.protectedBy ? 'protect' : 'clear',
				by: map.protectedBy
			};
		});
		if (announcedSlot && announcedMap) announceDiscordProtect(announcedSlot, announcedMap);
	}

	function setMapStatus(
		mapId: string,
		kind: 'pick' | 'ban' | 'tb' | 'clear',
		slot: PlayerSlot | null = null
	) {
		updateState((d) => {
			const map = d.maps.find((m) => m.id === mapId);
			if (!map) return;
			if (kind === 'pick' && slot) {
				if (map.status !== 'picked') {
					map.pickOrder = d.maps.reduce((acc, m) => Math.max(acc, m.pickOrder ?? 0), 0) + 1;
				}
				map.status = 'picked';
				map.actionedBy = slot;
				selectActiveMap(d, map.id);
				d.draftFlow.awaitingMapPlay = true;
			} else if (kind === 'ban' && slot) {
				map.status = 'banned';
				map.actionedBy = slot;
				map.pickOrder = null;
				map.protectedBy = null;
				d.draftFlow.awaitingMapPlay = false;
			} else if (kind === 'tb') {
				for (const m of d.maps) {
					if (m.status === 'tiebreaker') {
						m.status = 'available';
						m.actionedBy = null;
					}
				}
				map.status = 'tiebreaker';
				map.actionedBy = null;
				map.pickOrder = null;
				selectActiveMap(d, map.id);
				d.draftFlow.awaitingMapPlay = false;
			} else {
				Object.assign(map, { status: 'available', actionedBy: null, pickOrder: null, protectedBy: null, winner: null });
				d.draftFlow.manualProtectsDone = false;
				d.draftFlow.awaitingMapPlay = false;
			}
			reindexPickedMaps(d.maps);
			d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
			d.lastDraftEvent = { seq: (d.lastDraftEvent?.seq ?? 0) + 1, mapId, kind, by: slot };
		});
	}

	function resetDraftOnly() {
		updateState((d) => {
			for (const m of d.maps) {
				Object.assign(m, { status: 'available', actionedBy: null, pickOrder: null, protectedBy: null, winner: null });
			}
			resetDraftFields(d);
		});
		notify('Map draft reset to Step 1');
	}

	function reloadQualifiersPool() {
		updateState((d) => {
			d.poolName = 'BSSC QUALIFIERS';
			d.poolAuthor = 'snowwisslow';
			d.maps = cloneQualifiersMaps();
			selectActiveMap(d, d.maps[0]?.id ?? null);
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
				d.poolAuthor = pl.playlistAuthor || 'BSSC';
				d.maps = enriched;
				selectActiveMap(d, enriched[0]?.id ?? null);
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
				cd.remainingSeconds = Math.max(0, cd.remainingSeconds - Math.max(0, Math.floor((Date.now() - cd.startedAtMs) / 1000)));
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
		const side = (slot: PlayerSlot) => ({
			accuracy: Number(endForm[slot].accuracy) || 0,
			score: Math.round(Number(endForm[slot].score) || 0),
			misses: Math.max(0, Math.round(Number(endForm[slot].misses) || 0)),
			badCuts: Math.max(0, Math.round(Number(endForm[slot].badCuts) || 0)),
			fullCombo: Boolean(endForm[slot].fullCombo)
		});
		const p1 = side('p1');
		const p2 = side('p2');
		const winner: PlayedMapResult['winner'] =
			endWinnerMode !== 'auto'
				? endWinnerMode
				: p1.score > p2.score
					? 'p1'
					: p2.score > p1.score
						? 'p2'
						: p1.accuracy > p2.accuracy
							? 'p1'
							: p2.accuracy > p1.accuracy
								? 'p2'
								: 'draw';

		return {
			mapId: map?.id ?? 'custom',
			mapName: map?.songName ?? 'Unknown Map',
			songAuthorName: map?.songAuthorName ?? '',
			levelAuthorName: map?.levelAuthorName ?? '',
			difficulty: map?.difficulty ?? 'ExpertPlus',
			modifiers: [...(map?.modifiers ?? [])],
			coverUrl: map?.coverUrl ?? DEFAULT_FALLBACK_AVATAR,
			key: map?.key ?? '—',
			pickedBy: map?.status === 'tiebreaker' ? 'tb' : map?.status === 'picked' ? map.actionedBy : null,
			p1,
			p2,
			winner
		};
	}

	function pushMapResult(opts: { addPoint: boolean; switchScene: boolean }) {
		const result = buildPlayedResult();
		updateState((d) => {
			d.mapEnd.currentResult = result;
			if (opts.addPoint) {
				d.mapEnd.history = [...d.mapEnd.history, result];
				const poolMap = d.maps.find((m) => m.id === result.mapId);
				if (poolMap && (result.winner === 'p1' || result.winner === 'p2')) poolMap.winner = result.winner;
				if (result.winner === 'p1') d.p1.score += 1;
				if (result.winner === 'p2') d.p2.score += 1;
				if (d.draftFlow.awaitingMapPlay) {
					const playedIds = new Set(d.mapEnd.history.map((h) => h.mapId));
					if (!d.maps.some((m) => m.status === 'picked' && !playedIds.has(m.id))) {
						d.draftFlow.awaitingMapPlay = false;
					}
				}
			}
			if (opts.switchScene) {
				d.scene = 'mapend';
				d.sceneSeq += 1;
			}
		});
		notify(opts.addPoint ? 'Map result recorded & score updated' : 'Map End screen updated');
	}

	function removeHistoryEntry(idx: number) {
		updateState((d) => {
			const [removed] = d.mapEnd.history.splice(idx, 1);
			if (!removed) return;
			if (removed.winner === 'p1') d.p1.score = Math.max(0, d.p1.score - 1);
			else if (removed.winner === 'p2') d.p2.score = Math.max(0, d.p2.score - 1);

			const poolMap = d.maps.find((m) => m.id === removed.mapId);
			if (poolMap) {
				const latest = [...d.mapEnd.history].reverse().find((h) => h.mapId === removed.mapId);
				poolMap.winner = latest && (latest.winner === 'p1' || latest.winner === 'p2') ? latest.winner : null;
			}
			if (d.mapEnd.history.length > 0) {
				d.mapEnd.currentResult = d.mapEnd.history[d.mapEnd.history.length - 1];
			}
		});
		notify('Removed map from series log & adjusted score');
	}

	function clearSeriesLog() {
		updateState((d) => {
			for (const entry of d.mapEnd.history) {
				if (entry.winner === 'p1') d.p1.score = Math.max(0, d.p1.score - 1);
				else if (entry.winner === 'p2') d.p2.score = Math.max(0, d.p2.score - 1);
			}
			d.mapEnd.history = [];
			for (const m of d.maps) m.winner = null;
		});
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
		if (browser) {
			try {
				localStorage.setItem(
					BK_CREDS_STORAGE_KEY,
					JSON.stringify({ ...snap, authToken: '', refreshToken: '', oauthClientSecret: '' })
				);
			} catch {
				// Ignore storage errors
			}
		}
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
				bkCredsSavedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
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

	async function startBeatKhanaOAuth() {
		flushPendingPatches();
		const clientId = sync.state.beatkhana.oauthClientId.trim();
		if (!clientId) {
			notify('Enter your BeatKhana! OAuth Application Client ID first');
			return;
		}
		await saveBeatKhanaCredentials(true);
		const { verifier, challenge, state } = await generatePkcePair();
		sessionStorage.setItem(BK_PKCE_STORAGE_KEY, JSON.stringify({ verifier, state, redirectUri: bkRedirectUri }));
		const apiBase = (sync.state.beatkhana.apiUrl || 'https://api.beatkhana.com/api').replace(/\/$/, '');
		const authUrl = new URL(`${apiBase}/oauth/authorize`);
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
		await saveBeatKhanaCredentials(true);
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

	function upcomingMatchLabel(match: any): string {
		const { side1, side2 } = resolveMatchSides(match);
		return `${getTeamDisplayName(side1?.team, 'TBD')} vs ${getTeamDisplayName(side2?.team, 'TBD')}`;
	}

	function applyUpcomingTeam(target: PlayerInfo, side: any, name: string, fallbackSeed: number) {
		const t = side?.team;
		Object.assign(target, {
			name,
			avatarUrl: getTeamAvatarUrl(t, DEFAULT_FALLBACK_AVATAR),
			country: getTeamCountry(t, 'XX'),
			scoresaberId: side?.platformId ?? '',
			platformIds: side?.platformIds ?? [],
			source: side?.platformSource ?? 'scoresaber',
			seed: typeof t.seed === 'number' ? t.seed : fallbackSeed,
			score: side?.points ?? 0,
			globalRank: 0,
			countryRank: 0,
			pp: 0
		});
	}

	function loadUpcomingMatchIntoWaiting(match: any) {
		const { side1, side2 } = resolveMatchSides(match);
		if (!side1?.team || !side2?.team) return;
		const p1Name = getTeamDisplayName(side1.team, 'TBD');
		const p2Name = getTeamDisplayName(side2.team, 'TBD');
		const scheduledMs = parseMatchStartTimeMs(match?.scheduledTime ?? match?.startTime ?? null);
		updateState((d) => {
			d.waiting.countdown.scheduledMatchTimeMs = scheduledMs;
			if (match.matchType || match.bracketName) d.roundName = String(match.matchType || match.bracketName);
			if (typeof match.maxScore === 'number' && match.maxScore > 0) d.bestOf = match.maxScore * 2 - 1;
			applyUpcomingTeam(d.p1, side1, p1Name, 1);
			applyUpcomingTeam(d.p2, side2, p2Name, 2);
			d.gameplay.p1Telemetry = emptyTelemetry();
			d.gameplay.p2Telemetry = emptyTelemetry();
		});
		enrichPlayerStats('p1', side1.platformId || p1Name, p1Name);
		enrichPlayerStats('p2', side2.platformId || p2Name, p2Name);
		notify(`Loaded ${p1Name} vs ${p2Name} into Waiting screen`);
	}

	function waitForInitialSync(timeoutMs = 2500): Promise<void> {
		if (sync.synced || disposed) return Promise.resolve();
		return new Promise((resolve) => {
			const start = performance.now();
			initSyncTimer = setInterval(() => {
				if (disposed || sync.synced || performance.now() - start >= timeoutMs) {
					if (initSyncTimer) {
						clearInterval(initSyncTimer);
						initSyncTimer = null;
					}
					resolve();
				}
			}, 15);
		});
	}

	async function hydrateBeatKhanaCredentialsAndOAuth() {
		const [diskRes] = await Promise.all([
			fetch('/api/beatkhana/config').catch(() => null),
			waitForInitialSync()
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

		const search = new URLSearchParams(window.location.search);
		const oauthCode = search.get('code');
		const oauthState = search.get('state');
		const oauthError = search.get('error');

		if (oauthError) {
			activeTab = 'beatkhana';
			window.history.replaceState(null, '', window.location.pathname);
			notify(`BeatKhana! OAuth error: ${search.get('error_description') || oauthError}`);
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
			await saveBeatKhanaCredentials(true);
			if (disposed) return;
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

	const CORNER_POSITIONS: { id: CornerPosition; label: string }[] = [
		{ id: 'top-left', label: 'Top-Left' },
		{ id: 'top-center', label: 'Top-Center' },
		{ id: 'top-right', label: 'Top-Right' },
		{ id: 'bottom-left', label: 'Bottom-Left' },
		{ id: 'bottom-center', label: 'Bottom-Center' },
		{ id: 'bottom-right', label: 'Bottom-Right' }
	];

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
		spotifyClientSecretInput = '';
		window.location.href = data.authorizeUrl;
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
		const rollInfo = resolveSideSelectRolls(sync.state.p1, sync.state.p2, winnerSlot, sync.discordRolls);
		updateState((d) => {
			d.lastSideSelectEvent = {
				seq: (d.lastSideSelectEvent?.seq ?? 0) + 1,
				winnerSlot,
				p1Name: d.p1.name,
				p1Avatar: d.p1.avatarUrl,
				p2Name: d.p2.name,
				p2Avatar: d.p2.avatarUrl,
				roundName: d.roundName,
				...rollInfo
			};
		});
		notify(`Triggered Team 1 Side Selection (${sync.state[winnerSlot].name})`);
	}

	async function postDiscordRollAction(payload: Record<string, unknown>) {
		const { ok, data } = await apiPostJson('/api/discord/rolls', payload, 'Failed to reach /api/discord/rolls');
		if (ok && data?.rolls) sync.setDiscordRolls(data.rolls);
	}

	function toggleExcludeCaster(userId: string) {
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
		updateState((d) => {
			d.casters.excludedUserIds = (d.casters.excludedUserIds ?? []).filter((id) => id !== userId);
			const key = slot === 1 ? 'slot1UserId' : 'slot2UserId';
			const other = slot === 1 ? 'slot2UserId' : 'slot1UserId';
			if (d.casters[other] === userId) d.casters[other] = d.casters[key];
			d.casters[key] = d.casters[key] === userId ? null : userId;
		});
	}

	function resetAllState() {
		flushPendingPatches();
		const savedBk = { ...structuredClone($state.snapshot(sync.state.beatkhana)), swapSides: false };
		const savedCasters = structuredClone($state.snapshot(sync.state.casters));
		const savedSpotify = structuredClone($state.snapshot(sync.state.spotify));
		sync.resetAll((fresh) => {
			fresh.beatkhana = savedBk;
			fresh.casters = savedCasters;
			fresh.spotify = savedSpotify;
		});
		endMapId = sync.state.activeMapId ?? sync.state.maps[0]?.id ?? '';
		notify('Reset match state (kept BeatKhana!, Casters & Spotify settings)');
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
			if (tabParam === 'spotify' || spotifyOk || spotifyErr) {
				activeTab = 'spotify';
				if (spotifyOk === 'connected') notify('Spotify account connected');
				else if (spotifyErr) notify(spotifyErr);
				window.history.replaceState({}, '', window.location.pathname);
			}
		}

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
			if (initSyncTimer) clearInterval(initSyncTimer);
			if (telemetryFlushTimer) clearTimeout(telemetryFlushTimer);
			for (const t of patchTimers.values()) clearTimeout(t);
			patchTimers.clear();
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
			<button class="btn danger" onclick={resetAllState}>Reset All</button>
		</div>
	</header>

	<section class="switcher-bar">
		<div class="row-wrap">
			{#each SCENES as sc}
				<button class="scene-btn" class:active={sync.state.scene === sc.id} onclick={() => sync.setScene(sc.id)}>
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
				<button class="btn primary" onclick={markMapPlayed} title="Reveal the next draft step on the overlay after the picked map has been played">
					Map Played
				</button>
			{/if}
			<button class="btn primary" onclick={() => sync.setScene(sync.state.scene)}>Replay Transition</button>
		</div>
	</section>

	<div class="workspace" class:with-preview={showLivePreview}>
		<div class="controls-column">
			<nav class="tab-bar">
				{#each TABS as t}
					{@const suffix =
						t.id === 'beatkhana' && sync.state.beatkhana.enabled
							? ' (Live)'
							: t.id === 'casters' && sync.castersLive.members.length > 0
								? ` (${sync.castersLive.members.length})`
								: t.id === 'spotify' && sync.spotifyLive.status === 'playing'
									? ' (Live)'
									: ''}
					<button class:active={activeTab === t.id} onclick={() => (activeTab = t.id)}>
						{t.label}{suffix}
					</button>
				{/each}
			</nav>

			{#if activeTab === 'draft'}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">Map Pool &amp; Draft</h2>
							<p class="muted">Select a match flow and click maps in order — turns advance automatically.</p>
						</div>
						<div class="row-wrap">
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
							<button class="btn" onclick={() => triggerSideSelectAnimation('p1')} title="Play the Team 1 side selection roulette animation on the overlay">
								Team 1 Reveal
							</button>
							<button class="btn" disabled={sync.state.draftFlow.history.length === 0} onclick={undoLastFlowStep}>
								Undo Step
							</button>
							<button class="btn danger" onclick={resetDraftOnly}>Reset Draft</button>
						</div>
					</div>

					{#if sync.discordRolls.status !== 'disabled' || sync.discordRolls.p1Roll || sync.discordRolls.p2Roll || sync.discordRolls.unmatched.length > 0}
						{@const dRolls = sync.discordRolls}
						<div class="dyno-rolls-bar">
							<div class="row-wrap">
								<span class="field-label">Dyno d100</span>
								<span class="dyno-roll-pill tabular">{sync.state.p1.name}: <strong>{dRolls.p1Roll?.value ?? '—'}</strong></span>
								<span class="muted">vs</span>
								<span class="dyno-roll-pill tabular">{sync.state.p2.name}: <strong>{dRolls.p2Roll?.value ?? '—'}</strong></span>
								{#if dRolls.p1Roll && dRolls.p2Roll && dRolls.p1Roll.value !== dRolls.p2Roll.value}
									<span class="mini-tag pick">
										Roll winner: {dRolls.p1Roll.value > dRolls.p2Roll.value ? sync.state.p1.name : sync.state.p2.name}
									</span>
								{/if}
								{#if dRolls.error}<span class="muted">{dRolls.error}</span>{/if}
							</div>
							<div class="row-wrap">
								<button class="act-btn" onclick={() => postDiscordRollAction({ action: 'poll' })}>Poll Rolls</button>
								<button class="act-btn" onclick={() => postDiscordRollAction({ action: 'clear' })}>Clear</button>
							</div>
						</div>
						{#if dRolls.unmatched.length > 0}
							<div class="col-sm">
								{#each dRolls.unmatched as uRoll (uRoll.userId)}
									<div class="dyno-unmatched-item tabular">
										<span>{uRoll.displayName} rolled <strong>{uRoll.value}</strong></span>
										{#each (['p1', 'p2'] as const) as slot}
											<button
												class="act-btn"
												onclick={() =>
													postDiscordRollAction({
														action: 'assign',
														userId: uRoll.userId,
														slot,
														playerName: sync.state[slot].name
													})}
											>
												Assign {sync.state[slot].name}
											</button>
										{/each}
									</div>
								{/each}
							</div>
						{/if}
					{/if}

					<div class="sub-box">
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
							<div class="row-wrap">
								{#if remainingManualProtects > 0}
									<button
										class="btn primary"
										onclick={() => {
											updateState((d) => {
												d.draftFlow.manualProtectsDone = true;
												d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
											});
											notify('Skipped remaining manual protects & synced to BeatKhana step');
										}}
									>
										Skip Protects ({remainingManualProtects} left)
									</button>
								{/if}
								{#if sync.state.draftFlow.presetId === 'beatkhana' && !hasLeadingProtects}
									<button
										class="btn"
										onclick={() => {
											updateState((d) => {
												d.draftFlow.steps = [{ actor: 'p1', action: 'protect' }, { actor: 'p2', action: 'protect' }, ...d.draftFlow.steps];
												d.draftFlow.manualProtectsDone = false;
												d.draftFlow.currentStepIndex = computeSyncedFlowStepIndex(d.draftFlow, d.maps);
											});
											notify('Added manual P1/P2 Protect steps before BeatKhana flow');
										}}
									>
										+ Add P1/P2 Protects
									</button>
								{/if}
								<button class="btn" class:active-toggle={sync.state.draftFlow.flipped} onclick={toggleFlipFlow}>
									{sync.state.draftFlow.flipped ? 'Flipped: P2 Starts' : 'Standard: P1 Starts'}
								</button>
								<button
									class="btn"
									class:active-toggle={sync.state.draftFlow.autoTiebreaker}
									onclick={() => updateState((d) => { d.draftFlow.autoTiebreaker = !d.draftFlow.autoTiebreaker; })}
								>
									Auto-TB: {sync.state.draftFlow.autoTiebreaker ? 'On' : 'Off'}
								</button>
								<button class="btn" class:active-toggle={showFlowEditor} onclick={() => (showFlowEditor = !showFlowEditor)}>
									{showFlowEditor ? 'Done Editing Flow' : 'Customize Steps'}
								</button>
								<button class="btn" class:active-toggle={showManualOverride} onclick={() => (showManualOverride = !showManualOverride)}>
									{showManualOverride ? 'Hide Manual Override' : 'Manual Override'}
								</button>
							</div>
						</div>

						<div class="flow-timeline">
							{#each effectiveFlowSteps as step, idx}
								{@const isDone = idx < sync.state.draftFlow.currentStepIndex}
								{@const isActive = idx === sync.state.draftFlow.currentStepIndex}
								{@const chosenMap = historyMapNameForStep(idx)}
								<div class="step-chip {step.action} {step.actor ?? 'tb'}" class:done={isDone} class:active={isActive}>
									<div class="step-chip-top">
										<span class="step-idx tabular">{idx + 1}</span>
										<span class="trunc">{formatStepShort(step, sync.state.p1.name, sync.state.p2.name)}</span>
									</div>
									{#if chosenMap}
										<div class="step-chosen trunc">{chosenMap}</div>
									{:else if isActive}
										<div class="step-now">{sync.state.draftFlow.awaitingMapPlay ? 'Hidden (awaiting Map Played)' : 'Active step'}</div>
									{/if}
								</div>
							{/each}
						</div>

						{#if showFlowEditor}
							<div class="sub-box">
								<div class="row-between">
									<span class="field-label">Edit Match Flow Steps ({sync.state.draftFlow.steps.length})</span>
									<div class="row-wrap">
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
											<span class="editor-step-label">{formatStepShort(step, 'P1', 'P2')}</span>
											<div class="btn-group">
												<button class="act-btn" disabled={idx === 0} onclick={() => moveCustomStep(idx, -1)}>↑</button>
												<button class="act-btn" disabled={idx === sync.state.draftFlow.steps.length - 1} onclick={() => moveCustomStep(idx, 1)}>↓</button>
												<button class="act-btn ban" onclick={() => removeCustomStep(idx)}>✕</button>
											</div>
										</div>
									{/each}
								</div>
							</div>
						{/if}
					</div>

					<div class="col-md">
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
										<span class="mini-tag">{formatDifficulty(map.difficulty)}</span>
										{#if map.modifiers?.length}<span class="mini-tag mod tabular">{map.modifiers.join(' + ')}</span>{/if}
										{#if map.protectedBy}<span class="mini-tag gold">Protected ({sync.state[map.protectedBy].name})</span>{/if}
										{#if map.status === 'picked'}
											<span class="mini-tag pick">Pick #{map.pickOrder} ({map.actionedBy ? sync.state[map.actionedBy].name : ''})</span>
										{:else if map.status === 'banned'}
											<span class="mini-tag ban">Banned ({map.actionedBy ? sync.state[map.actionedBy].name : ''})</span>
										{:else if map.status === 'tiebreaker'}
											<span class="mini-tag tb">TB</span>
										{/if}
									</div>
									<div class="row-sub">
										{map.songAuthorName} — Mapped by {map.levelAuthorName} ({Math.round(map.bpm)} BPM / {map.nps} NPS)
									</div>
								</div>

								<div class="row-flow-action">
									{#if activeFlowStep}
										<button
											class="guided-btn {activeFlowStep.action} {activeFlowStep.actor ?? 'tb'}"
											disabled={!eligibility.ok}
											onclick={() => applyCurrentFlowStep(map.id)}
										>
											{eligibility.ok
												? formatStepShort(activeFlowStep, sync.state.p1.name, sync.state.p2.name)
												: eligibility.reason}
										</button>
									{:else if isFlowComplete}
										<span class="flow-done-tag">Draft Done</span>
									{/if}
									<button class="act-btn" class:selected={editingMapId === map.id} onclick={() => (editingMapId = editingMapId === map.id ? null : map.id)}>
										Diff / Mods
									</button>
									<button
										class="act-btn"
										onclick={() => {
											updateState((d) => selectActiveMap(d, map.id));
											notify(`Active map set to ${map.songName}`);
										}}
									>
										Set Active
									</button>
								</div>

								{#if editingMapId === map.id}
									<div class="map-meta-editor">
										<label class="inline-field">
											<span>Difficulty</span>
											<select
												value={map.difficulty}
												onchange={(e) => setMapDifficulty(map.id, (e.target as HTMLSelectElement).value as PoolMap['difficulty'])}
											>
												{#each DIFFICULTY_OPTIONS as opt}<option value={opt.value}>{opt.label}</option>{/each}
											</select>
										</label>
										<div class="row-wrap">
											<span class="mods-label">Modifiers</span>
											<div class="mods-chips">
												{#each BEAT_SABER_MODIFIERS as mod}
													<button
														class="act-btn mod-chip tabular"
														class:selected={map.modifiers?.includes(mod.code) ?? false}
														title={mod.label}
														onclick={() => toggleMapModifier(map.id, mod.code)}
													>
														{mod.code}
													</button>
												{/each}
												{#if map.modifiers?.length}
													<button class="act-btn ban" onclick={() => clearMapModifiers(map.id)}>Clear Mods</button>
												{/if}
											</div>
										</div>
									</div>
								{/if}

								{#if showManualOverride}
									<div class="row-controls">
										<div class="btn-group">
											{#each (['p1', 'p2'] as const) as s}
												<button class="act-btn gold" class:selected={map.protectedBy === s} onclick={() => toggleProtect(map.id, s)}>
													Prot {s.toUpperCase()}
												</button>
											{/each}
										</div>
										<div class="btn-group">
											{#each (['p1', 'p2'] as const) as s}
												<button class="act-btn pick" class:selected={map.status === 'picked' && map.actionedBy === s} onclick={() => setMapStatus(map.id, 'pick', s)}>
													Pick {s.toUpperCase()}
												</button>
											{/each}
										</div>
										<div class="btn-group">
											{#each (['p1', 'p2'] as const) as s}
												<button class="act-btn ban" class:selected={map.status === 'banned' && map.actionedBy === s} onclick={() => setMapStatus(map.id, 'ban', s)}>
													Ban {s.toUpperCase()}
												</button>
											{/each}
										</div>
										<div class="btn-group">
											<button class="act-btn" class:selected={map.status === 'tiebreaker'} onclick={() => setMapStatus(map.id, 'tb')}>TB</button>
											<button class="act-btn" onclick={() => setMapStatus(map.id, 'clear')}>Clear</button>
										</div>
									</div>
								{/if}
							</div>
						{/each}
					</div>
				</div>
			{/if}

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
									const v = (e.target as HTMLInputElement).value;
									patchDebounced('roundName', (d) => { d.roundName = v; });
								}}
							/>
						</label>
						<label class="field">
							<span>Best Of</span>
							<select
								value={sync.state.bestOf}
								onchange={(e) => {
									const v = Number((e.target as HTMLSelectElement).value);
									updateState((d) => { d.bestOf = v; });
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
									const v = (e.target as HTMLInputElement).value;
									patchDebounced('poolName', (d) => { d.poolName = v; });
								}}
							/>
						</label>
					</div>

					<div class="players-grid">
						{#each (['p1', 'p2'] as const) as slot}
							{@const player = sync.state[slot]}
							<div class="player-editor {slot}">
								<div class="pe-head">
									<img src={player.avatarUrl} alt="" class="pe-avatar" />
									<div class="pe-title">
										<div class="row-wrap">
											<span class="pe-side {slot}-label">{slot === 'p1' ? 'Player 1 (Left)' : 'Player 2 (Right)'}</span>
											<span class="mini-tag">{player.source === 'beatleader' ? 'BeatLeader' : 'ScoreSaber'}</span>
										</div>
										<strong class="display">{player.name}</strong>
									</div>
									<div class="row-wrap">
										<button class="btn" onclick={() => adjustScore(slot, -1)}>−</button>
										<span class="step-val display tabular">{player.score}</span>
										<button class="btn primary" onclick={() => adjustScore(slot, 1)}>+</button>
									</div>
								</div>

								<div class="pe-replay-bar">
									<div class="row-wrap">
										<span class="pe-replay-lbl">Replay</span>
										<button class="btn small" class:primary={(player.replaysRemaining ?? 1) > 0} onclick={() => toggleReplayAvailable(slot)}>
											{(player.replaysRemaining ?? 1) > 0 ? 'Available' : 'Used'}
										</button>
									</div>
									<div class="row-wrap">
										<button class="btn primary small" onclick={() => triggerReplayCall(slot, true)}>Call Replay</button>
										<button class="btn small" onclick={() => triggerReplayCall(slot, false)}>Preview Anim</button>
									</div>
								</div>

								<div class="lookup-row">
									<input
										type="text"
										placeholder="ScoreSaber / BeatLeader URL, ID, or name..."
										bind:value={playerQueries[slot]}
										onkeydown={(e) => e.key === 'Enter' && lookupPlayer(slot)}
									/>
									<button class="btn" disabled={fetchingPlayer === slot} onclick={() => lookupPlayer(slot)}>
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
												patchDebounced(`name-${slot}`, (d) => { d[slot].name = v; });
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
													patchDebounced(`seed-${slot}`, (d) => { d[slot].seed = parsed; });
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
												patchDebounced(`pfp-${slot}`, (d) => { d[slot].avatarUrl = v || DEFAULT_FALLBACK_AVATAR; });
											}}
										/>
										<label class="btn file-btn">
											Upload PFP
											<input type="file" accept="image/*" onchange={(e) => handlePfpUpload(slot, e)} hidden />
										</label>
									</div>
								</div>
							</div>
						{/each}
					</div>

					<div class="broadcast-ops-card">
						<div class="row-between">
							<div>
								<h3 class="display ops-title">Break / Timeout</h3>
								<p class="muted">
									Trigger a 5-minute break curtain on the overlay (syncs with BeatKhana! <code>match:callTimeout</code> / <code>match:endTimeout</code> when connected).
								</p>
							</div>
							<div class="row-wrap">
								<button class="btn small" onclick={resetReplays}>Reset Both Replays</button>
								<span class="ops-sync-tag" class:online={sync.state.beatkhana.enabled && bkBridge.hasLiveMatch}>
									{sync.state.beatkhana.enabled && bkBridge.hasLiveMatch ? 'BeatKhana! Timeout Sync Live' : 'Local Overlay Mode'}
								</span>
							</div>
						</div>

						<div class="ops-block">
							<div class="row-between">
								<span class="field-label">Break Duration</span>
								<div class="row-wrap">
									{#each [180, 300, 600] as sec}
										<button class="btn small" class:primary={breakDurationSec === sec} onclick={() => (breakDurationSec = sec)}>
											{sec / 60}m
										</button>
									{/each}
								</div>
							</div>
							<div class="row-wrap">
								<button class="btn p1-tint" disabled={breakBusy} onclick={() => startBreakTimeout('team', 'p1')}>
									{sync.state.p1.name} Break ({formatDuration(breakDurationSec)})
								</button>
								<button class="btn p2-tint" disabled={breakBusy} onclick={() => startBreakTimeout('team', 'p2')}>
									{sync.state.p2.name} Break ({formatDuration(breakDurationSec)})
								</button>
								<button class="btn primary" disabled={breakBusy} onclick={() => startBreakTimeout('technical', null)}>
									Technical Break (No Timer)
								</button>
							</div>
							{#if breakIsActive}
								<div class="ops-active-break tabular">
									<div class="row-wrap">
										<span class="ops-active-clock display">{breakIsIndefinite ? 'STAND BY' : formatDuration(breakRemainingSec)}</span>
										<span>
											{#if breakIsIndefinite}
												Active: <strong>Technical Break</strong> (Local, no timer)
											{:else}
												Active: <strong>{sync.state.breakTimeout.callerName}</strong> ({sync.state.breakTimeout.source === 'beatkhana' ? 'BeatKhana!' : 'Manual'})
											{/if}
										</span>
									</div>
									<div class="row-wrap">
										{#if !breakIsIndefinite}
											<button class="btn small" onclick={() => extendBreakTimeout(60)}>+1:00</button>
										{/if}
										<button class="btn danger small" disabled={breakBusy} onclick={endBreakTimeout}>End Break</button>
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
					</div>
				</div>
			{/if}

			{#if activeTab === 'waiting'}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">Waiting for Match</h2>
							<p class="muted">Control countdown timer, center headline, and countdown label.</p>
						</div>
						<button class="btn primary" onclick={() => sync.setScene('waiting')}>Show Waiting Scene</button>
					</div>

					<div class="col-md">
						<div class="row-wrap">
							{#each [60, 180, 300, 600] as sec}
								<button class="btn" onclick={() => setCountdownDuration(sec)}>{sec / 60}:00</button>
							{/each}
							<button class="btn primary" onclick={toggleCountdown}>
								{sync.state.waiting.countdown.running ? 'Pause Timer' : 'Start Timer'}
							</button>
						</div>
						<div class="custom-cd">
							<label class="field"><span>Minutes</span><input type="number" min="0" max="120" bind:value={cdMinutes} /></label>
							<label class="field"><span>Seconds</span><input type="number" min="0" max="59" bind:value={cdSeconds} /></label>
							<button class="btn" onclick={() => setCountdownDuration((Number(cdMinutes) || 0) * 60 + (Number(cdSeconds) || 0), false)}>
								Set Timer
							</button>
							<label class="field">
								<span>Target Clock Time</span>
								<input type="datetime-local" class="cd-datetime" bind:value={cdTargetInput} />
							</label>
							<button class="btn" onclick={() => (cdTargetInput ? setCountdownUntil(Date.parse(cdTargetInput)) : notify('Pick a target date & time first'))}>
								Count Until Time
							</button>
						</div>
						{#if sync.state.waiting.countdown.scheduledMatchTimeMs}
							{@const schedMs = sync.state.waiting.countdown.scheduledMatchTimeMs}
							<div class="dyno-rolls-bar">
								<div class="row-wrap">
									<span class="field-label">Match Start Time</span>
									<strong class="tabular">{formatLocalMatchTime(schedMs)}</strong>
									{#if sync.state.waiting.countdown.running && sync.state.waiting.countdown.targetTimeMs === schedMs}
										<span class="mini-tag pick">Counting to start</span>
									{/if}
								</div>
								<button class="btn primary" onclick={() => setCountdownUntil(schedMs, 'Match Start')}>Count Until Match Start</button>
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
									patchDebounced('w-head', (d) => { d.waiting.headline = v; });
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
									patchDebounced('w-cdlbl', (d) => { d.waiting.countdown.label = v; });
								}}
							/>
						</label>
					</div>
				</div>
			{/if}

			{#if activeTab === 'preview'}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">Local Map Preview (.mp4)</h2>
							<p class="muted">
								Drop <code>.mp4</code> files into <code>static/previews/</code> named by BeatSaver key (e.g. <code>4dc1c.mp4</code>) or hash. If no file matches, the overlay shows a pure black screen.
							</p>
						</div>
						<div class="row-wrap">
							<button class="btn" onclick={refreshPreviews} disabled={loadingPreviews}>
								{loadingPreviews ? 'Scanning...' : 'Rescan Folder'}
							</button>
							<button class="btn primary" onclick={() => sync.setScene('preview')}>Show Preview Scene</button>
						</div>
					</div>

					<div class="grid-2">
						<label class="field">
							<span>Preview Map (for auto-match &amp; Lower-Third)</span>
							<select
								value={sync.state.preview.mapId ?? ''}
								onchange={(e) => {
									const v = (e.target as HTMLSelectElement).value || null;
									updateState((d) => { d.preview.mapId = v; d.preview.restartToken += 1; });
								}}
							>
								{#each sync.state.maps as m}<option value={m.id}>!bsr {m.key} — {m.songName}</option>{/each}
							</select>
						</label>
						<label class="field">
							<span>Local Video Override ({previewFiles.length} found)</span>
							<select
								value={sync.state.preview.manualFile ?? ''}
								onchange={(e) => {
									const v = (e.target as HTMLSelectElement).value || null;
									updateState((d) => { d.preview.manualFile = v; d.preview.forceBlack = false; d.preview.restartToken += 1; });
								}}
							>
								<option value="">Auto-match by map key / hash</option>
								{#each previewFiles as f}<option value={f.filename}>{f.filename}</option>{/each}
							</select>
						</label>
					</div>

					<div class="row-wrap">
						<button class="btn primary" onclick={() => updateState((d) => { d.preview.playing = !d.preview.playing; })}>
							{sync.state.preview.playing ? 'Pause Video' : 'Play Video'}
						</button>
						<button class="btn" onclick={() => updateState((d) => { d.preview.restartToken += 1; d.preview.forceShowcase = false; d.preview.playing = true; })}>
							Restart 0:00
						</button>
						{#each [
							['muted', sync.state.preview.muted, 'Muted', 'Audio On'],
							['showHud', sync.state.preview.showHud, 'HUD: Visible', 'HUD: Hidden'],
							['forceShowcase', sync.state.preview.forceShowcase, 'Split Showcase Active', 'Force Split Showcase'],
							['forceBlack', sync.state.preview.forceBlack, 'Black Screen Forced', 'Force Black Screen']
						] as const as [key, on, onLbl, offLbl]}
							<button class="btn" class:active-toggle={on} onclick={() => updateState((d) => { d.preview[key] = !d.preview[key]; })}>
								{on ? onLbl : offLbl}
							</button>
						{/each}
					</div>

					<div class="grid-3">
						<label class="field">
							<span>Blur &amp; Split Showcase After (seconds, 0 = off)</span>
							<input
								type="number"
								min="0"
								max="300"
								value={sync.state.preview.blurAfterSeconds}
								oninput={(e) => {
									const v = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
									patchDebounced('pv-blur', (d) => { d.preview.blurAfterSeconds = v; });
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
									patchDebounced('pv-vol', (d) => { d.preview.volume = v; }, 50);
								}}
							/>
						</div>
						<div class="field">
							<span>Split Showcase Volume ({Math.round(sync.state.preview.showcaseVolume * 100)}%)</span>
							<input
								type="range"
								min="0"
								max="1"
								step="0.05"
								value={sync.state.preview.showcaseVolume}
								oninput={(e) => {
									const v = Number((e.target as HTMLInputElement).value);
									patchDebounced('pv-showcase-vol', (d) => { d.preview.showcaseVolume = v; }, 50);
								}}
							/>
						</div>
					</div>

					{#if previewFiles.length === 0}
						<div class="empty-box">
							No <code>.mp4</code> files currently detected in <code>static/previews/</code>. The Map Preview scene will render a pure black screen until a video file is added.
						</div>
					{/if}
				</div>
			{/if}

			{#if activeTab === 'mapend'}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">Map End Result</h2>
							<p class="muted">Enter map accuracies and scores, then push to the Map End scene.</p>
						</div>
						<button class="btn" onclick={clearSeriesLog}>Clear Series Log</button>
					</div>

					<div class="grid-2">
						<label class="field">
							<span>Map Played</span>
							<select bind:value={endMapId}>
								{#each sync.state.maps as m}<option value={m.id}>!bsr {m.key} — {m.songName}</option>{/each}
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
						{#each (['p1', 'p2'] as const) as slot}
							<div class="player-editor {slot}">
								<div class="pe-side {slot}-label">{sync.state[slot].name} ({slot.toUpperCase()})</div>
								<div class="grid-2">
									<label class="field"><span>Accuracy (%)</span><input type="number" step="0.01" min="0" max="100" bind:value={endForm[slot].accuracy} /></label>
									<label class="field"><span>Score</span><input type="number" step="100" min="0" bind:value={endForm[slot].score} /></label>
									<label class="field"><span>Misses</span><input type="number" min="0" bind:value={endForm[slot].misses} /></label>
									<label class="field"><span>Bad Cuts</span><input type="number" min="0" bind:value={endForm[slot].badCuts} /></label>
								</div>
								<label class="check-field">
									<input type="checkbox" bind:checked={endForm[slot].fullCombo} />
									<span>Full Combo (FC)</span>
								</label>
							</div>
						{/each}
					</div>

					<div class="row-wrap">
						<button class="btn" onclick={() => pushMapResult({ addPoint: false, switchScene: false })}>Update Display Only</button>
						<button class="btn" onclick={() => pushMapResult({ addPoint: false, switchScene: true })}>Update &amp; Switch to Map End</button>
						<button class="btn primary" onclick={() => pushMapResult({ addPoint: true, switchScene: true })}>Record Result + Add Series Point &amp; Switch</button>
						<button class="btn" onclick={() => sync.setScene('matchend')}>Show Match End Overview</button>
					</div>

					<div class="sub-box">
						<span class="field-label">Match Overview Log ({sync.state.mapEnd.history.length} recorded maps)</span>
						{#if sync.state.mapEnd.history.length === 0}
							<p class="muted">Click "Record Result + Add Series Point" after each map to build the Match End overview.</p>
						{:else}
							<div class="col-sm">
								{#each sync.state.mapEnd.history as entry, idx}
									<div class="history-row tabular">
										<span class="mini-tag">M{idx + 1}</span>
										<strong class="history-map trunc">{entry.mapName}</strong>
										<span class="history-scores">
											{sync.state.p1.name} {formatAcc(entry.p1.accuracy)}% vs {sync.state.p2.name} {formatAcc(entry.p2.accuracy)}%
										</span>
										<button class="act-btn ban" onclick={() => removeHistoryEntry(idx)}>Remove</button>
									</div>
								{/each}
							</div>
						{/if}
					</div>
				</div>
			{/if}

			{#if activeTab === 'beatkhana'}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">BeatKhana! &amp; Replay Compositor</h2>
							<p class="muted">Connect live match data, picks/bans, synchronized ChroViewer replays, and real-time TA scores — or stay in Manual Mode anytime.</p>
						</div>
						<div class="row-wrap">
							{#if sync.state.beatkhana.enabled}
								<button class="btn" onclick={reconnectBeatKhana}>Reconnect</button>
								<button class="btn danger" onclick={() => toggleBeatKhanaLive(false)}>Switch to Manual Mode</button>
							{:else}
								<button class="btn primary" onclick={() => toggleBeatKhanaLive(true)}>Enable BeatKhana! Live Mode</button>
							{/if}
						</div>
					</div>

					<div class="grid-2">
						<div class="bk-status-card" class:ok={bkBridge.wsStatus === 'authenticated'} class:err={bkBridge.wsStatus === 'error'}>
							<span class="bk-k">BeatKhana! WebSocket</span>
							<strong class="bk-v">{bkBridge.wsMessage}</strong>
						</div>
						<div class="bk-status-card" class:ok={bkBridge.taStatus === 'in_match' || bkBridge.taStatus === 'connected'} class:err={bkBridge.taStatus === 'error'}>
							<span class="bk-k">TournamentAssistant (TA)</span>
							<strong class="bk-v">{bkBridge.taMessage}</strong>
						</div>
					</div>

					<div class="row-wrap">
						<button class="btn" class:active-toggle={sync.state.gameplay.replay.enabled} onclick={() => updateState((d) => { d.gameplay.replay.enabled = !d.gameplay.replay.enabled; })}>
							Replay Compositor: {sync.state.gameplay.replay.enabled ? 'On' : 'Off'}
						</button>
						<button class="btn" class:active-toggle={sync.state.gameplay.simulateLive} onclick={() => updateState((d) => { d.gameplay.simulateLive = !d.gameplay.simulateLive; })}>
							{sync.state.gameplay.simulateLive ? 'Live Gameplay HUD Simulated' : 'Simulate Live Gameplay HUD'}
						</button>
						<button
							class="btn"
							class:active-toggle={sync.state.gameplay.isReplay}
							onclick={() => updateState((d) => {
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

					<div class="sub-box">
						<span class="field-label">Replay Compositor (ChroViewer Multiview)</span>
						<div class="grid-3">
							<label class="field">
								<span>Sync Mode</span>
								<select value={sync.state.gameplay.replay.syncKind} onchange={(e) => { const v = (e.target as HTMLSelectElement).value as ReplaySyncKind; updateState((d) => { d.gameplay.replay.syncKind = v; }); }}>
									{#each syncOptions as opt}<option value={opt.value}>{opt.label}</option>{/each}
								</select>
							</label>
							<label class="field">
								<span>Saber Model</span>
								<select value={sync.state.gameplay.replay.saber} onchange={(e) => { const v = (e.target as HTMLSelectElement).value as ReplaySaberModel; updateState((d) => { d.gameplay.replay.saber = v; }); }}>
									{#each saberOptions as opt}<option value={opt.value}>{opt.label}</option>{/each}
								</select>
							</label>
							<label class="field">
								<span>Lighting Mode</span>
								<select value={sync.state.gameplay.replay.lights} onchange={(e) => { const v = (e.target as HTMLSelectElement).value as ReplayLightMode; updateState((d) => { d.gameplay.replay.lights = v; }); }}>
									{#each lightOptions as opt}<option value={opt.value}>{opt.label}</option>{/each}
								</select>
							</label>
						</div>

						<div class="grid-3">
							{#each [
								['masterVolume', 'Master Volume'],
								['hitsoundVolume', 'Hitsound Volume']
							] as const as [key, lbl]}
								<div class="field">
									<span>{lbl} ({Math.round(sync.state.gameplay.replay[key] * 100)}%)</span>
									<input
										type="range"
										min="0"
										max="1"
										step="0.05"
										value={sync.state.gameplay.replay[key]}
										oninput={(e) => {
											const v = Number((e.target as HTMLInputElement).value);
											patchDebounced(`rp-${key}`, (d) => { d.gameplay.replay[key] = v; }, 50);
										}}
									/>
								</div>
							{/each}
							<label class="field">
								<span>Wait Timeout (seconds)</span>
								<input
									type="number"
									min="1"
									max="60"
									value={sync.state.gameplay.replay.waitSeconds}
									oninput={(e) => {
										const v = Math.max(1, Math.min(60, Number((e.target as HTMLInputElement).value) || 30));
										patchDebounced('rp-wait', (d) => { d.gameplay.replay.waitSeconds = v; });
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
											patchDebounced(`pid-${slot}`, (d) => {
												d[slot].scoresaberId = v;
												if (/^\d+$/.test(v)) d[slot].platformIds = [v, ...(d[slot].platformIds ?? []).filter((id) => id !== v)];
											});
										}}
									/>
								</label>
							{/each}
						</div>

						<div class="row-wrap">
							{#each [
								['disableGameUI', 'Hide In-Game HUD (use BSSC broadcast HUD)'],
								['hidePlatform', 'Hide Beat Saber Platform']
							] as const as [key, lbl]}
								<label class="check-field">
									<input
										type="checkbox"
										checked={sync.state.gameplay.replay[key]}
										onchange={(e) => {
											const checked = (e.target as HTMLInputElement).checked;
											updateState((d) => { d.gameplay.replay[key] = checked; });
										}}
									/>
									<span>{lbl}</span>
								</label>
							{/each}
						</div>
					</div>

					<div class="lookup-row">
						<input
							type="text"
							placeholder="BeatKhana! Tournament Slug (e.g. BSSC2026)"
							value={sync.state.beatkhana.tournamentSlug}
							oninput={(e) => {
								const v = (e.target as HTMLInputElement).value;
								patchDebounced('bk-slug', (d) => { d.beatkhana.tournamentSlug = v; });
							}}
						/>
						<button class="btn" disabled={loadingUpcoming} onclick={fetchBeatKhanaUpcoming}>
							{loadingUpcoming ? 'Fetching...' : 'Auto-Find GUID & Upcoming Matches'}
						</button>
					</div>

					<div class="grid-3">
						{#each [
							['tournamentGuid', 'Tournament GUID (UUID)', 'Auto-filled from Slug above'],
							['overlayGuid', 'Overlay GUID (optional)', 'From beatkhana.com/overlay/manage/...'],
							['matchGuid', 'Direct Match GUID (optional)', 'Or follow any single match directly']
						] as const as [key, lbl, ph]}
							<label class="field">
								<span>{lbl}</span>
								<input
									type="text"
									placeholder={ph}
									value={sync.state.beatkhana[key]}
									oninput={(e) => {
										const v = (e.target as HTMLInputElement).value.trim();
										patchDebounced(`bk-${key}`, (d) => { d.beatkhana[key] = v; });
									}}
								/>
							</label>
						{/each}
					</div>

					<div class="sub-box">
						<label class="field">
							<span>BeatKhana! API Key (<code>bk_...</code> — fastest) or OAuth Access Token</span>
							<input
								type="password"
								placeholder="Paste bk_... API key from beatkhana.com/developers, or sign in via OAuth below"
								value={sync.state.beatkhana.authToken}
								oninput={(e) => {
									const v = (e.target as HTMLInputElement).value.trim();
									patchDebounced('bk-tok', (d) => {
										d.beatkhana.authToken = v;
										if (v) d.beatkhana.hasAuthToken = true;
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
										patchDebounced('bk-cid', (d) => { d.beatkhana.oauthClientId = v; });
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
										patchDebounced('bk-csec', (d) => {
											d.beatkhana.oauthClientSecret = v;
											if (v) d.beatkhana.hasClientSecret = true;
										});
									}}
								/>
							</label>
						</div>

						<div class="row-wrap">
							<button class="btn primary" disabled={savingBkCreds} onclick={() => saveBeatKhanaCredentials(false)}>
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
										updateState((d) => {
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
								<a class="btn" href={`https://beatkhana.com/overlay/manage/${encodeURIComponent(sync.state.beatkhana.tournamentSlug)}/${encodeURIComponent(sync.state.beatkhana.overlayGuid)}`} target="_blank" rel="noreferrer">Open BK Overlay Manager</a>
								<a class="btn" href={`https://beatkhana.com/coordinate/${encodeURIComponent(sync.state.beatkhana.tournamentSlug)}/${encodeURIComponent(sync.state.beatkhana.overlayGuid)}`} target="_blank" rel="noreferrer">Open BK Coordinator</a>
							{/if}
							<button class="btn" onclick={() => (showBkAdvanced = !showBkAdvanced)}>
								{showBkAdvanced ? 'Hide Endpoints' : 'Advanced Endpoints'}
							</button>
						</div>

						<p class="muted">
							{#if bkCredsSavedAt}Saved to <code>beatkhana.config.json</code> at {bkCredsSavedAt}. {/if}
							BeatKhana! OAuth Redirect URI: <code>{bkRedirectUri}</code> · Required scopes: <code>{sync.state.beatkhana.oauthScopes}</code>
						</p>
					</div>

					{#if showBkAdvanced}
						<div class="grid-2">
							{#each [
								['wsUrl', 'BeatKhana! WebSocket URL'],
								['apiUrl', 'BeatKhana! API URL']
							] as const as [key, lbl]}
								<label class="field">
									<span>{lbl}</span>
									<input
										type="text"
										value={sync.state.beatkhana[key]}
										oninput={(e) => {
											const v = (e.target as HTMLInputElement).value.trim();
											patchDebounced(`bk-${key}`, (d) => { d.beatkhana[key] = v; });
										}}
									/>
								</label>
							{/each}
						</div>
					{/if}

					{#if upcomingBkMatches.length > 0}
						<div class="sub-box">
							<span class="field-label">Upcoming BeatKhana! Matches ({upcomingBkMatches.length})</span>
							<div class="col-sm">
								{#each upcomingBkMatches as m}
									{@const startMs = parseMatchStartTimeMs(m?.scheduledTime ?? m?.startTime ?? null)}
									<div class="history-row">
										<span class="mini-tag">{m.matchType || m.bracketName || 'Match'}</span>
										{#if startMs}<span class="mini-tag tabular">{formatLocalMatchTime(startMs)}</span>{/if}
										<strong class="history-map trunc">{upcomingMatchLabel(m)}</strong>
										{#if startMs}
											<button class="act-btn" onclick={() => { loadUpcomingMatchIntoWaiting(m); setCountdownUntil(startMs, upcomingMatchLabel(m)); }}>
												Timer to Start
											</button>
										{/if}
										<button class="act-btn" onclick={() => loadUpcomingMatchIntoWaiting(m)}>Load Waiting</button>
										{#if m.guid}
											<button
												class="act-btn pick"
												onclick={async () => {
													updateState((d) => { d.beatkhana.matchGuid = String(m.guid); d.beatkhana.enabled = true; });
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

			{#if activeTab === 'casters'}
				{@const liveVc = sync.castersLive}
				{@const rosterMembers = sync.state.casters.mockEnabled ? MOCK_CASTERS_MEMBERS : liveVc.members}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">Casters &amp; Discord Announcer</h2>
							<p class="muted">Casters &amp; speaking state sync live from BeatKhana!'s bot; our bot posts Protect actions to Discord.</p>
						</div>
						<div class="row-wrap">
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
							<button class="btn primary" onclick={() => sync.setScene('casters')}>Show Casters Scene</button>
						</div>
					</div>

					<div class="sub-box">
						<div class="row-wrap">
							<button
								class="btn"
								class:active-toggle={sync.state.casters.cornerEnabled}
								onclick={() => updateState((d) => { d.casters.cornerEnabled = !d.casters.cornerEnabled; })}
							>
								Casters Dock: {sync.state.casters.cornerEnabled ? 'On' : 'Off'}
							</button>
							<button
								class="btn"
								class:active-toggle={Boolean(sync.state.casters.mockEnabled)}
								onclick={() => updateState((d) => { d.casters.mockEnabled = !d.casters.mockEnabled; })}
							>
								Mock Casters: {sync.state.casters.mockEnabled ? 'On' : 'Off'}
							</button>
						</div>
						<div class="col-sm">
							{#each SCENES.filter((s) => s.id !== 'casters') as sc (sc.id)}
								{@const isShown = sync.state.casters.cornerScenes.includes(sc.id)}
								{@const isLive = sync.state.scene === sc.id}
								<div class="corner-scene-row" class:is-live={isLive} class:is-hidden={!isShown}>
									<button class="act-btn" class:selected={isShown} onclick={() => toggleCornerOverlayScene('casters', sc.id)}>
										{isShown ? 'On' : 'Off'}
									</button>
									<div class="corner-scene-name">
										<strong>{sc.label}</strong>
										{#if isLive}<span class="mini-tag pick">Live</span>{/if}
									</div>
									<span class="mini-tag">{getCasterDockBay(sc.id).label}</span>
								</div>
							{/each}
						</div>
						<p class="muted">Built-in framed Commentary Bay embedded directly into each scene's layout — automatically reclaims scene space when toggled off.</p>
					</div>

					<div class="sub-box">
						<div class="row-between">
							<span class="field-label">
								{sync.state.casters.mockEnabled ? 'Mock Casters Roster' : 'BeatKhana! Casters Roster'} ({rosterMembers.length})
							</span>
							<div class="row-wrap">
								<button class="btn" onclick={() => updateState((d) => { d.casters.slot1UserId = null; d.casters.slot2UserId = null; })}>Auto Slots</button>
								<button class="btn" onclick={() => updateState((d) => { [d.casters.slot1UserId, d.casters.slot2UserId] = [d.casters.slot2UserId, d.casters.slot1UserId]; })}>Swap Slot 1 / 2</button>
							</div>
						</div>
						{#if rosterMembers.length === 0}
							<p class="muted">No casters reported yet — enable BeatKhana! Live Mode on a match with a Casters Channel or assigned casters.</p>
						{:else}
							<div class="col-sm">
								{#each rosterMembers as m (m.id)}
									{@const isExcluded = sync.state.casters.excludedUserIds.includes(m.id)}
									{@const isSlot1 = sync.state.casters.slot1UserId === m.id}
									{@const isSlot2 = sync.state.casters.slot2UserId === m.id}
									<div class="history-row">
										<img src={m.avatarUrl || DEFAULT_FALLBACK_AVATAR} alt={m.displayName} class="caster-roster-avatar" class:speaking={m.speaking} />
										<strong class="history-map trunc">{m.displayName}</strong>
										<span class="mini-tag" class:pick={m.speaking} class:ban={!m.speaking && (m.selfMute || m.serverMute)}>
											{m.speaking ? 'Speaking' : m.selfMute || m.serverMute ? 'Muted' : 'Silent'}
										</span>
										<button class="act-btn" class:selected={isSlot1} onclick={() => assignCasterSlot(1, m.id)}>{isSlot1 ? 'Slot 1 ✓' : 'Slot 1'}</button>
										<button class="act-btn" class:selected={isSlot2} onclick={() => assignCasterSlot(2, m.id)}>{isSlot2 ? 'Slot 2 ✓' : 'Slot 2'}</button>
										<button class="act-btn" class:ban={isExcluded} onclick={() => toggleExcludeCaster(m.id)}>{isExcluded ? 'Hidden' : 'Hide'}</button>
									</div>
								{/each}
							</div>
						{/if}
					</div>

					<div class="grid-2">
						{#each [
							['headline', 'Casters Scene Headline'],
							['subtitle', 'Casters Scene Subtitle']
						] as const as [key, lbl]}
							<label class="field">
								<span>{lbl}</span>
								<input
									type="text"
									value={sync.state.casters[key]}
									oninput={(e) => {
										const v = (e.target as HTMLInputElement).value;
										patchDebounced(`cas-${key}`, (d) => { d.casters[key] = v; });
									}}
								/>
							</label>
						{/each}
					</div>

					<div class="sub-box">
						<div class="row-between">
							<div>
								<span class="field-label">Discord Protect Announcer (Saba Cup Bot)</span>
								<p class="muted">Posts <code>&lt;Player&gt; Protected &lt;Map Name&gt; (&lt;Map Code&gt;)</code> to Discord whenever you Protect a map.</p>
							</div>
							{#if discordChannelStatus}
								<span class="mini-tag" class:pick={discordChannelStatus.ok} class:ban={!discordChannelStatus.ok}>
									{discordChannelStatus.ok ? `Verified #${discordChannelStatus.channelName}` : discordChannelStatus.error ?? 'Error'}
								</span>
							{/if}
						</div>
						<div class="grid-2">
							<label class="field">
								<span>Protect Text Channel ID</span>
								<input type="text" placeholder="Discord Text Channel ID" bind:value={discordChannelId} />
							</label>
							<label class="field">
								<span>Bot Token {discordHasToken ? `(saved: ${discordTokenMasked})` : ''}</span>
								<input type="password" placeholder={discordHasToken ? 'Leave blank to keep saved token' : 'Paste Discord Bot Token'} bind:value={discordBotTokenInput} />
							</label>
						</div>
						<div class="row-wrap">
							<button class="btn" class:active-toggle={discordEnabled} onclick={() => (discordEnabled = !discordEnabled)}>
								Protect Bot: {discordEnabled ? 'On' : 'Off'}
							</button>
							<button class="btn primary" disabled={savingDiscordCreds} onclick={() => saveDiscordConfig('save')}>
								{savingDiscordCreds ? 'Saving...' : 'Save Config'}
							</button>
							<button class="btn" disabled={savingDiscordCreds} onclick={() => saveDiscordConfig('verify')}>Verify Channel</button>
						</div>
					</div>
				</div>
			{/if}

			{#if activeTab === 'spotify'}
				{@const liveSp = sync.spotifyLive}
				<div class="panel">
					<div class="panel-head">
						<div>
							<h2 class="display">Spotify Now Playing</h2>
							<p class="muted">Server-side Official Spotify Web API poller with per-scene corner positioning on the 1920×1080 overlay.</p>
						</div>
						<div class="row-wrap">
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
							<button class="btn" disabled={savingSpotify || !spotifyHasRefreshToken} onclick={() => saveSpotifyConfig('poll')}>
								{savingSpotify ? 'Polling...' : 'Poll Now'}
							</button>
						</div>
					</div>

					<div class="sub-box">
						<div class="row-between">
							<span class="field-label">Current Playback</span>
							{#if liveSp.track || liveSp.autoPaused}
								<div class="row-wrap">
									{#if liveSp.autoPaused}<span class="mini-tag">Auto-paused</span>{/if}
									{#if liveSp.track}<span class="mini-tag" class:pick={liveSp.track.isPlaying}>{liveSp.track.isPlaying ? 'Playing' : 'Paused'}</span>{/if}
								</div>
							{/if}
						</div>
						{#if liveSp.track}
							<div class="spotify-live-strip">
								{#if liveSp.track.albumArtUrl}
									<img src={liveSp.track.albumArtUrl} alt={liveSp.track.title} class="spotify-live-cover" />
								{/if}
								<div class="spotify-track-meta">
									<strong>{liveSp.track.title}</strong>
									<span class="muted">{liveSp.track.artists} ({formatSpotifyMs(liveSp.track.progressMs)} / {formatSpotifyMs(liveSp.track.durationMs)})</span>
								</div>
							</div>
						{:else if liveSp.error}
							<p class="muted">{liveSp.error}</p>
						{:else}
							<p class="muted">{liveSp.connected ? 'No active track detected on Spotify right now.' : 'Connect your Spotify Premium account below to display live playback.'}</p>
						{/if}
					</div>

					<div class="sub-box">
						<div class="row-wrap">
							{#each [
								['cornerEnabled', 'Corner Overlay', Boolean(sync.state.spotify.cornerEnabled)],
								['hideWhenPaused', 'Hide When Paused', Boolean(sync.state.spotify.hideWhenPaused)],
								['showAlbumArt', 'Album Art', sync.state.spotify.showAlbumArt !== false],
								['autoPauseOnInactiveScene', 'Auto-Pause', sync.state.spotify.autoPauseOnInactiveScene !== false],
								['autoResumeOnActiveScene', 'Auto-Resume', sync.state.spotify.autoResumeOnActiveScene !== false],
								['previewSample', 'Preview Sample Track', Boolean(sync.state.spotify.previewSample)]
							] as const as [key, lbl, isOn]}
								<button
									class="btn"
									class:active-toggle={isOn}
									onclick={() => updateState((d) => { d.spotify[key] = !isOn; })}
								>
									{lbl}: {isOn ? 'On' : 'Off'}
								</button>
							{/each}
							<button class="btn" onclick={resetAllSpotifyLayouts}>Reset All Positions</button>
						</div>

						<div class="col-sm">
							{#each SCENES as sc (sc.id)}
								{@const isShown = sync.state.spotify.cornerScenes.includes(sc.id)}
								{@const isLive = sync.state.scene === sc.id}
								{@const layout = resolveSpotifyCornerLayout(sync.state.spotify, sc.id)}
								<div class="corner-scene-row" class:is-live={isLive} class:is-hidden={!isShown}>
									<button class="act-btn" class:selected={isShown} onclick={() => toggleCornerOverlayScene('spotify', sc.id)}>
										{isShown ? 'On' : 'Off'}
									</button>
									<div class="corner-scene-name">
										<strong>{sc.label}</strong>
										{#if isLive}<span class="mini-tag pick">Live</span>{/if}
									</div>
									<div class="corner-scene-controls">
										<select
											class="corner-select"
											aria-label={`${sc.label} spotify anchor`}
											value={layout.position}
											onchange={(e) => setSpotifyCornerPosition(sc.id, (e.target as HTMLSelectElement).value as CornerPosition)}
										>
											{#each CORNER_POSITIONS as pos}<option value={pos.id}>{pos.label}</option>{/each}
										</select>
										<label class="corner-offset">
											<span>X</span>
											<input type="number" step="4" min="-960" max="1920" value={layout.offsetX} oninput={(e) => setSpotifyCornerOffset(sc.id, 'offsetX', (e.target as HTMLInputElement).value)} />
										</label>
										<label class="corner-offset">
											<span>Y</span>
											<input type="number" step="4" min="-540" max="1080" value={layout.offsetY} oninput={(e) => setSpotifyCornerOffset(sc.id, 'offsetY', (e.target as HTMLInputElement).value)} />
										</label>
										<button class="act-btn" onclick={() => setSpotifyCornerPosition(sc.id, 'bottom-right')}>Reset</button>
									</div>
								</div>
							{/each}
						</div>
						<p class="muted">Each scene stores its own anchor and pixel offsets on the 1920×1080 stage (X/Y are edge margins, or horizontal nudge from center for Center anchors).</p>
					</div>

					<div class="sub-box">
						<div class="row-between">
							<div>
								<span class="field-label">Spotify Developer App (OAuth 2.0)</span>
								<p class="muted">Stored in <code>spotify.config.json</code> (0600) on the server only.</p>
							</div>
							{#if spotifyAccountName}<span class="mini-tag pick">Account: {spotifyAccountName}</span>{/if}
						</div>
						<div class="grid-2">
							<label class="field"><span>Client ID</span><input type="text" placeholder="Spotify App Client ID" bind:value={spotifyClientId} /></label>
							<label class="field">
								<span>Client Secret {spotifyHasClientSecret ? `(saved: ${spotifySecretMasked})` : ''}</span>
								<input type="password" placeholder={spotifyHasClientSecret ? 'Leave blank to keep saved secret' : 'Paste Spotify Client Secret'} bind:value={spotifyClientSecretInput} />
							</label>
						</div>
						<div class="field">
							<span>Redirect URI (register this exact URL in Spotify Dashboard)</span>
							<div class="lookup-row">
								<input type="text" placeholder={spotifySuggestedRedirectUri || 'http://127.0.0.1:3000/api/spotify/callback'} bind:value={spotifyRedirectUri} />
								<button class="btn" type="button" onclick={() => (spotifyRedirectUri = spotifySuggestedRedirectUri)}>Use Suggested</button>
								<button class="btn" type="button" onclick={() => copyText(spotifyRedirectUri.trim() || spotifySuggestedRedirectUri, 'Copied Spotify Redirect URI', 'Could not copy Redirect URI automatically')}>Copy URI</button>
							</div>
							<p class="muted">Spotify rejects <code>localhost</code>. Use an <code>https://</code> domain or loopback <code>http://127.0.0.1:...</code>.</p>
						</div>
						<div class="row-wrap">
							<button class="btn" class:active-toggle={spotifyEnabled} onclick={() => (spotifyEnabled = !spotifyEnabled)}>Polling: {spotifyEnabled ? 'On' : 'Off'}</button>
							<button class="btn" disabled={savingSpotify} onclick={() => saveSpotifyConfig('save')}>{savingSpotify ? 'Saving...' : 'Save Credentials'}</button>
							<button class="btn primary" disabled={connectingSpotify} onclick={connectSpotifyAccount}>
								{connectingSpotify ? 'Redirecting...' : spotifyHasRefreshToken ? 'Reconnect Spotify' : 'Connect Spotify Account'}
							</button>
							{#if spotifyHasRefreshToken}
								<button class="btn danger" disabled={savingSpotify} onclick={() => saveSpotifyConfig('disconnect')}>Disconnect</button>
							{/if}
							<button class="btn" type="button" onclick={() => (showSpotifyManual = !showSpotifyManual)}>
								{showSpotifyManual ? 'Hide Manual Code' : 'Manual Code'}
							</button>
						</div>
						{#if spotifyHasRefreshToken && !spotifyHasPlaybackControl}
							<p class="muted">Click <strong>Reconnect Spotify</strong> once to grant playback control for Auto-Pause / Auto-Resume.</p>
						{/if}
						{#if showSpotifyManual}
							<div class="field">
								<span>Paste Redirected Callback URL or Code</span>
								<div class="lookup-row">
									<input type="text" placeholder="http://127.0.0.1:3000/api/spotify/callback?code=..." bind:value={manualSpotifyCode} />
									<button class="btn primary" disabled={connectingSpotify || !manualSpotifyCode.trim()} onclick={submitManualSpotifyCode}>Complete Auth</button>
								</div>
							</div>
						{/if}
					</div>
				</div>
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

	{#if statusToast}<div class="toast">{statusToast}</div>{/if}
</div>

<style>
	.desk { min-height: 100vh; background: var(--bg-ground); color: var(--ink-primary); display: flex; flex-direction: column; }
	.row-wrap { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
	.row-between { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
	.col-sm { display: flex; flex-direction: column; gap: 8px; }
	.col-md { display: flex; flex-direction: column; gap: 12px; }
	.trunc { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

	.desk-header { padding: 16px 28px; border-bottom: 2px solid #fff; display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
	.desk-brand { display: flex; align-items: center; gap: 14px; }
	.brand-mark { width: 44px; height: 44px; background: #fff; display: flex; align-items: center; justify-content: center; }
	.brand-mark img { width: 32px; height: auto; }
	.brand-title { font-size: 18px; font-weight: 900; line-height: 1.1; }
	.brand-sub { font-size: 13px; color: var(--ink-muted); }

	.conn-pill { display: inline-flex; align-items: center; gap: 8px; padding: 7px 12px; border: 1.5px solid rgba(255, 255, 255, 0.3); font-size: 13px; font-weight: 600; color: var(--ink-secondary); }
	.conn-dot { width: 8px; height: 8px; background: var(--accent-ban); }
	.conn-pill.online { border-color: var(--accent-pick); color: #fff; }
	.conn-pill.online .conn-dot { background: var(--accent-pick); }

	.btn { appearance: none; background: var(--bg-plate); color: var(--ink-primary); border: 1.5px solid rgba(255, 255, 255, 0.36); padding: 8px 14px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px; transition: background 140ms ease, border-color 140ms ease, color 140ms ease; }
	.btn.small { padding: 4px 10px; font-size: 12px; }
	.btn:hover:not(:disabled) { background: var(--bg-elevated); border-color: var(--line-strong); }
	.btn:focus-visible, .scene-btn:focus-visible, .tab-bar button:focus-visible, .act-btn:focus-visible, .guided-btn:focus-visible, .monitor-foot a:focus-visible, .file-btn:focus-within { outline: 2px solid var(--line-strong); outline-offset: 2px; }
	.btn:active:not(:disabled) { transform: translateY(1px); }
	.btn:disabled { opacity: 0.45; cursor: not-allowed; }
	.btn.primary { background: var(--bg-invert); color: var(--ink-on-invert); border-color: var(--bg-invert); }
	.btn.primary:hover:not(:disabled) { background: #e4e4e4; }
	.btn.active-toggle { background: var(--bg-elevated); color: var(--ink-primary); border-color: var(--line-strong); box-shadow: inset 3px 0 0 var(--accent-pick); }
	.btn.active-toggle:hover:not(:disabled) { background: #1f1f1f; }
	.btn.winter-toggle.active-toggle { border-color: #d8ecff; color: #f0f7ff; box-shadow: inset 3px 0 0 #9cd6ff; }
	.btn.danger { border-color: rgba(184, 50, 50, 0.7); color: var(--ink-danger); }
	.btn.danger:hover { background: var(--accent-ban); color: #fff; border-color: var(--accent-ban); }
	.btn.p1-tint { border-color: var(--accent-p1); }
	.btn.p2-tint { border-color: var(--accent-p2); }
	.file-btn { cursor: pointer; }

	.switcher-bar { padding: 14px 28px; border-bottom: 1.5px solid rgba(255, 255, 255, 0.22); background: var(--bg-plate); display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
	.scene-btn { appearance: none; background: var(--bg-ground); color: var(--ink-primary); border: 2px solid rgba(255, 255, 255, 0.32); padding: 10px 18px; display: flex; align-items: center; gap: 10px; cursor: pointer; transition: background 140ms ease, border-color 140ms ease, color 140ms ease; }
	.scene-btn:hover { border-color: #fff; }
	.scene-btn.active { background: var(--bg-invert); color: var(--ink-on-invert); border-color: var(--bg-invert); }
	.scene-key { font-size: 11px; font-weight: 700; padding: 2px 6px; border: 1px solid currentColor; opacity: 0.65; }
	.scene-name { font-size: 14px; font-weight: 700; }
	.inline-field { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--ink-secondary); }

	.workspace { flex: 1; padding: 24px 28px; display: grid; grid-template-columns: 1fr; gap: 24px; align-items: start; }
	.workspace.with-preview { grid-template-columns: minmax(0, 1fr) 520px; }
	@media (max-width: 1280px) { .workspace.with-preview { grid-template-columns: 1fr; } }

	.tab-bar { display: flex; gap: 6px; margin-bottom: 16px; border-bottom: 1.5px solid rgba(255, 255, 255, 0.24); padding-bottom: 10px; flex-wrap: wrap; }
	.tab-bar button { appearance: none; background: transparent; color: var(--ink-secondary); border: 1.5px solid transparent; padding: 8px 16px; font-family: var(--font-body); font-size: 14px; font-weight: 600; cursor: pointer; transition: background 140ms ease, border-color 140ms ease, color 140ms ease; }
	.tab-bar button:hover { color: #fff; border-color: rgba(255, 255, 255, 0.3); }
	.tab-bar button.active { background: var(--bg-invert); color: var(--ink-on-invert); border-color: var(--bg-invert); }

	.panel { background: var(--bg-plate); border: 1.5px solid rgba(255, 255, 255, 0.26); padding: 22px; display: flex; flex-direction: column; gap: 20px; }
	.panel-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; padding-bottom: 16px; border-bottom: 1px solid rgba(255, 255, 255, 0.16); }
	.panel-head h2 { font-size: 18px; font-weight: 700; }
	.muted { margin-top: 4px; font-size: 13px; color: var(--ink-muted); }
	.sub-box { border-top: 1px solid var(--line-subtle); padding-top: 16px; display: flex; flex-direction: column; gap: 12px; }
	.field-label { font-size: 13px; font-weight: 600; color: var(--ink-secondary); }

	.flow-toolbar { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
	.flow-select-field { flex: 1; min-width: 260px; }
	.flow-timeline { display: grid; grid-template-columns: repeat(auto-fill, minmax(132px, 1fr)); gap: 8px; }
	.step-chip { border: 1.5px solid rgba(255, 255, 255, 0.2); border-top-width: 3px; background: var(--bg-plate); padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; }
	.step-chip.p1 { border-top-color: var(--accent-p1); }
	.step-chip.p2 { border-top-color: var(--accent-p2); }
	.step-chip.tb { border-top-color: #fff; }
	.step-chip.done { opacity: 0.62; }
	.step-chip.active { background: #fff; color: #000; border-color: #fff; }
	.step-chip.active.protect { border-top-color: var(--accent-protect); }
	.step-chip.active.ban { border-top-color: var(--accent-ban); }
	.step-chip.active.pick { border-top-color: var(--accent-pick); }
	.step-chip-top { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; }
	.step-idx { font-size: 11px; opacity: 0.6; }
	.step-chosen { font-size: 11px; color: var(--ink-secondary); }
	.step-now { font-size: 11px; font-weight: 700; color: #000; opacity: 0.72; }

	.editor-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(185px, 1fr)); gap: 6px; }
	.editor-row { display: flex; align-items: center; gap: 8px; border: 1px solid rgba(255, 255, 255, 0.2); padding: 6px 8px; background: var(--bg-plate); font-size: 12px; }
	.editor-step-label { flex: 1; font-weight: 600; }

	.map-row { border: 1.5px solid rgba(255, 255, 255, 0.22); background: var(--bg-ground); padding: 12px; display: grid; grid-template-columns: 60px 1fr auto; gap: 14px; align-items: center; }
	@media (max-width: 720px) { .map-row { grid-template-columns: 60px 1fr; } .row-flow-action { grid-column: 1 / -1; } }
	.map-row.is-protected { border-color: var(--accent-protect); }
	.map-row.is-picked, .map-row.is-tb { border-color: #fff; background: var(--bg-elevated); }
	.map-row.is-banned { border-color: rgba(184, 50, 50, 0.6); }
	.map-row.is-banned .row-title { color: var(--ink-secondary); }
	.row-cover { width: 60px; height: 60px; object-fit: cover; border: 1px solid rgba(255, 255, 255, 0.4); }
	.row-info { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
	.row-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 15px; }
	.row-sub { font-size: 12px; color: var(--ink-muted); }
	.row-flow-action { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }

	.mini-tag { font-size: 11px; font-weight: 700; padding: 2px 7px; border: 1px solid rgba(255, 255, 255, 0.35); color: #fff; }
	.mini-tag.gold { border-color: var(--accent-protect); color: var(--ink-protect); }
	.mini-tag.pick { background: var(--accent-pick); border-color: var(--accent-pick); }
	.mini-tag.ban { background: var(--accent-ban); border-color: var(--accent-ban); }
	.mini-tag.tb, .mini-tag.mod { background: #fff; color: #000; border-color: #fff; }

	.guided-btn { appearance: none; padding: 9px 14px; font-family: var(--font-body); font-size: 13px; font-weight: 700; border: 2px solid #fff; background: #fff; color: #000; cursor: pointer; white-space: nowrap; transition: background 140ms ease, border-color 140ms ease, color 140ms ease; }
	.guided-btn.protect { background: var(--accent-protect); border-color: var(--accent-protect); color: #000; }
	.guided-btn.ban { background: var(--accent-ban); border-color: var(--accent-ban); color: #fff; }
	.guided-btn.pick { background: var(--accent-pick); border-color: var(--accent-pick); color: #fff; }
	.guided-btn:disabled { background: var(--bg-elevated); border-color: rgba(255, 255, 255, 0.2); color: var(--ink-muted); cursor: not-allowed; }
	.flow-done-tag { font-size: 12px; font-weight: 700; padding: 6px 10px; border: 1px solid rgba(255, 255, 255, 0.3); color: var(--ink-secondary); }

	.map-meta-editor { grid-column: 1 / -1; border-top: 1px solid rgba(255, 255, 255, 0.16); padding-top: 10px; display: flex; flex-direction: column; gap: 10px; }
	.mods-label { font-size: 12px; font-weight: 600; color: var(--ink-secondary); }
	.mods-chips { display: flex; gap: 5px; flex-wrap: wrap; }
	.mod-chip { min-width: 38px; text-align: center; }
	.row-controls { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 8px; padding-top: 8px; border-top: 1px solid rgba(255, 255, 255, 0.12); }
	.btn-group { display: flex; gap: 4px; }

	.act-btn { appearance: none; background: var(--bg-plate); color: var(--ink-secondary); border: 1px solid rgba(255, 255, 255, 0.25); padding: 5px 10px; font-size: 12px; font-weight: 600; cursor: pointer; transition: background 140ms ease, border-color 140ms ease, color 140ms ease; }
	.act-btn:hover { color: #fff; border-color: #fff; }
	.act-btn.gold.selected { background: var(--accent-protect); color: #000; border-color: var(--accent-protect); }
	.act-btn.pick.selected { background: var(--accent-pick); color: #fff; border-color: var(--accent-pick); }
	.act-btn.ban.selected { background: var(--accent-ban); color: #fff; border-color: var(--accent-ban); }
	.act-btn.selected { background: #fff; color: #000; border-color: #fff; }

	.grid-2, .players-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
	.grid-3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 14px; }
	@media (max-width: 820px) { .players-grid, .grid-2, .grid-3 { grid-template-columns: 1fr; } }

	.field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--ink-secondary); }
	input[type='text'], input[type='number'], input[type='password'], input[type='datetime-local'], select { background: #000; color: #fff; border: 1.5px solid rgba(255, 255, 255, 0.3); padding: 8px 10px; font-family: var(--font-body); font-size: 14px; }
	input:focus-visible, select:focus-visible { outline: 2px solid var(--line-strong); outline-offset: 1px; border-color: var(--line-strong); }
	.cd-datetime { color-scheme: dark; }
	.lookup-row { display: flex; gap: 8px; }
	.lookup-row input { flex: 1; min-width: 0; }
	.check-field { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: #fff; cursor: pointer; }
	.custom-cd { display: flex; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
	code { background: rgba(255, 255, 255, 0.14); padding: 1px 6px; color: #fff; }
	.empty-box { border: 1.5px dashed rgba(255, 255, 255, 0.28); padding: 16px; font-size: 13px; color: var(--ink-secondary); line-height: 1.5; }

	.player-editor { border-top: 4px solid var(--line-subtle); padding-top: 16px; display: flex; flex-direction: column; gap: 14px; }
	.player-editor.p1 { border-top-color: var(--accent-p1); }
	.player-editor.p2 { border-top-color: var(--accent-p2); }
	.pe-head { display: flex; align-items: center; gap: 12px; }
	.pe-avatar { width: 48px; height: 48px; object-fit: cover; border: 1.5px solid #fff; }
	.pe-title { flex: 1; display: flex; flex-direction: column; gap: 4px; }
	.pe-side { font-size: 12px; font-weight: 700; }
	.p1-label { color: var(--ink-p1); }
	.p2-label { color: var(--ink-p2); }
	.step-val { font-size: 22px; font-weight: 800; min-width: 28px; text-align: center; }
	.pe-replay-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 8px 10px; border: 1px solid var(--line-subtle); background: var(--bg-ground); }
	.pe-replay-lbl { font-size: 12px; font-weight: 700; color: var(--ink-secondary); }

	.history-row { display: flex; align-items: center; gap: 10px; border: 1px solid rgba(255, 255, 255, 0.2); background: #000; padding: 8px 12px; font-size: 13px; }
	.history-map { flex: 1; min-width: 0; }
	.history-scores { color: var(--ink-secondary); white-space: nowrap; }

	.bk-status-card { border: 1.5px solid rgba(255, 255, 255, 0.24); background: #000; padding: 12px 14px; display: flex; flex-direction: column; gap: 4px; }
	.bk-status-card.ok { border-color: var(--accent-pick); }
	.bk-status-card.err { border-color: var(--accent-ban); }
	.bk-k { font-size: 12px; color: var(--ink-muted); }
	.bk-v { font-size: 13px; color: #fff; }

	.caster-roster-avatar { width: 30px; height: 30px; object-fit: cover; border: 1.5px solid rgba(255, 255, 255, 0.25); filter: grayscale(100%) brightness(0.55); flex-shrink: 0; }
	.caster-roster-avatar.speaking { border-color: #fff; filter: none; }

	.corner-scene-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; border: 1px solid rgba(255, 255, 255, 0.2); background: #000; padding: 8px 10px; }
	.corner-scene-row.is-live { border-color: #fff; }
	.corner-scene-row.is-hidden .corner-scene-controls { opacity: 0.45; }
	.corner-scene-name { display: flex; align-items: center; gap: 8px; min-width: 140px; flex: 1; font-size: 13px; }
	.corner-scene-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
	.corner-select { background: #000; color: #fff; border: 1px solid rgba(255, 255, 255, 0.3); padding: 5px 8px; font-size: 12px; font-family: inherit; }
	.corner-offset { display: flex; align-items: center; gap: 5px; border: 1px solid rgba(255, 255, 255, 0.3); background: #000; padding: 0 6px; font-size: 11px; color: rgba(255, 255, 255, 0.7); font-variant-numeric: tabular-nums; }
	.corner-offset:focus-within { border-color: var(--line-strong); outline: 2px solid var(--line-strong); outline-offset: 2px; }
	.corner-offset input { width: 58px; background: transparent; border: none; color: var(--ink-primary); padding: 5px 2px; font-size: 12px; font-family: inherit; font-variant-numeric: tabular-nums; outline: none; }

	.spotify-live-strip { display: flex; align-items: center; gap: 12px; }
	.spotify-live-cover { width: 40px; height: 40px; object-fit: cover; border: 1px solid var(--line-mid); flex-shrink: 0; display: block; }
	.spotify-track-meta { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
	.spotify-track-meta strong { font-size: 14px; color: var(--ink-primary); }

	.dyno-rolls-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 10px 14px; border: 1px solid var(--line-mid); background: var(--bg-ground); }
	.dyno-roll-pill { font-size: 13px; padding: 3px 8px; border: 1px solid var(--line-subtle); background: var(--bg-plate); }
	.dyno-unmatched-item { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13px; padding: 6px 10px; border: 1px dashed var(--line-mid); background: var(--bg-ground); }

	.live-break-pill { display: inline-flex; align-items: center; gap: 8px; padding: 4px 8px 4px 12px; border: 1.5px solid var(--accent-p1); background: rgba(200, 40, 56, 0.18); font-size: 12px; font-weight: 800; color: #fff; }
	.lbp-dot { width: 8px; height: 8px; background: var(--accent-p1); flex-shrink: 0; }
	.broadcast-ops-card { border: 1px solid var(--line-mid); background: var(--bg-ground); padding: 16px; display: flex; flex-direction: column; gap: 14px; }
	.ops-title { font-size: 15px; margin: 0 0 4px; }
	.ops-sync-tag { font-size: 12px; font-weight: 700; padding: 4px 10px; border: 1px solid var(--line-mid); color: var(--ink-secondary); background: var(--bg-plate); }
	.ops-sync-tag.online { border-color: #fff; color: #fff; }
	.ops-block { border-top: 1px solid var(--line-subtle); padding-top: 12px; display: flex; flex-direction: column; gap: 10px; }
	.ops-active-break { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 10px 12px; border: 1.5px solid #fff; background: var(--bg-plate); }
	.ops-active-clock { font-size: 20px; font-weight: 900; color: #fff; }
	.ops-hint { font-size: 12px; }

	.monitor-column { border: 2px solid #fff; background: var(--bg-plate); position: sticky; top: 20px; }
	.monitor-head { padding: 12px 16px; border-bottom: 1.5px solid rgba(255, 255, 255, 0.24); display: flex; align-items: center; justify-content: space-between; font-size: 14px; font-weight: 700; }
	.monitor-scene { background: #fff; color: #000; font-size: 12px; font-weight: 700; padding: 2px 8px; text-transform: uppercase; }
	.monitor-frame { width: 100%; aspect-ratio: 16 / 9; background: #000; overflow: hidden; }
	.monitor-frame iframe { width: 100%; height: 100%; border: 0; display: block; }
	.monitor-foot { padding: 10px 16px; border-top: 1px solid rgba(255, 255, 255, 0.2); display: flex; justify-content: space-between; font-size: 12px; color: var(--ink-muted); }
	.monitor-foot a { color: #fff; text-decoration: none; font-weight: 600; }
	.toast { position: fixed; bottom: 24px; right: 24px; background: #fff; color: #000; padding: 12px 20px; font-size: 14px; font-weight: 700; border: 2px solid #000; box-shadow: 0 0 0 2px #fff; z-index: 200; }
</style>
