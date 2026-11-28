<script lang="ts">
	import type { LivePlayerTelemetry, OverlayState } from '$lib/types';
	import MatchHeader from './MatchHeader.svelte';
	import ReplayCompositor, {
		type ReplayCompositorState,
		type ReplayPlayer,
		type ReplayPlayerScore,
		type ReplayPlayerStatus,
		type ReplayScore
	} from './ReplayCompositor.svelte';

	let { state: overlay, monitorMode = false }: { state: OverlayState; monitorMode?: boolean } =
		$props();

	// Maximized dual-tile pixel geometry inside the 1920x1080 broadcast frame
	// Stage inner width = 1920 - 24 (12px L/R margin) = 1896px
	// Two tiles of 940x720 with a 16px center gap (940 + 16 + 940 = 1896)
	const STAGE_WIDTH = 1896;
	const STAGE_HEIGHT = 720;
	const TILE_WIDTH = 940;
	const TILE_HEIGHT = 720;
	const TILE_GAP = 16;

	// Native 1410x1080 render resolution per live replay inside ChroViewer,
	// uniformly scaled by exact 2/3 into the two 940x720 stage frames.
	const REPLAY_RENDER_WIDTH = 1410;
	const REPLAY_RENDER_HEIGHT = 1080;
	const COMPOSITOR_SCALE_X = TILE_WIDTH / REPLAY_RENDER_WIDTH;
	const COMPOSITOR_SCALE_Y = TILE_HEIGHT / REPLAY_RENDER_HEIGHT;
	const COMPOSITOR_P2_X = Math.round((TILE_WIDTH + TILE_GAP) / COMPOSITOR_SCALE_X); // 1434 exact
	const COMPOSITOR_WIDTH = COMPOSITOR_P2_X + REPLAY_RENDER_WIDTH; // 2844 exact
	const COMPOSITOR_HEIGHT = REPLAY_RENDER_HEIGHT; // 1080 exact
	const REPLAY_RENDER_SETTINGS = {
		renderScale: 1,
		outputWidth: REPLAY_RENDER_WIDTH,
		outputHeight: REPLAY_RENDER_HEIGHT
	} as const;

	let compositorReady = $state(false);
	let compositorState = $state<ReplayCompositorState | null>(null);
	let compositorScores = $state<ReplayPlayerScore[]>([]);

	function resolveNumericIds(primary: string, extra?: readonly string[]): string[] {
		const out: string[] = [];
		for (const raw of [primary, ...(extra ?? [])]) {
			const trimmed = String(raw ?? '').trim();
			if (/^\d+$/.test(trimmed) && !out.includes(trimmed)) {
				out.push(trimmed);
			}
		}
		return out;
	}

	function normalizeAccuracy(raw: number | undefined): number {
		if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return 0;
		return raw > 0 && raw <= 1 ? raw * 100 : raw;
	}

	function toReplayScoreInput(tel: LivePlayerTelemetry): ReplayScore | null {
		const hasData =
			tel.score > 0 ||
			tel.accuracy > 0 ||
			tel.combo > 0 ||
			tel.notesMissed > 0 ||
			tel.badCuts > 0 ||
			tel.wallHits > 0 ||
			tel.bombHits > 0 ||
			tel.songPosition !== undefined;
		if (!hasData) return null;
		const out: ReplayScore = {
			score: tel.score,
			accuracy: Math.max(0, Math.min(1, tel.accuracy / 100)),
			combo: tel.combo,
			notesMissed: tel.notesMissed,
			badCuts: tel.badCuts,
			wallHits: tel.wallHits,
			bombHits: tel.bombHits
		};
		if (tel.songPosition !== undefined) out.songPosition = tel.songPosition;
		if (tel.scoreWithModifiers !== undefined) out.scoreWithModifiers = tel.scoreWithModifiers;
		if (tel.maxScore !== undefined) out.maxScore = tel.maxScore;
		if (tel.maxScoreWithModifiers !== undefined)
			out.maxScoreWithModifiers = tel.maxScoreWithModifiers;
		if (tel.maxCombo !== undefined) out.maxCombo = tel.maxCombo;
		if (tel.playerHealth !== undefined) out.playerHealth = tel.playerHealth;
		return out;
	}

	function fromReplayScore(score: ReplayScore): LivePlayerTelemetry {
		const out: LivePlayerTelemetry = {
			accuracy: normalizeAccuracy(score.accuracy),
			score: Math.round(score.scoreWithModifiers ?? score.score ?? 0),
			combo: Math.round(score.combo ?? 0),
			notesMissed: Math.round(score.notesMissed ?? 0),
			badCuts: Math.round(score.badCuts ?? 0),
			wallHits: Math.round(score.wallHits ?? 0),
			bombHits: Math.round(score.bombHits ?? 0)
		};
		if (typeof score.songPosition === 'number' && Number.isFinite(score.songPosition)) {
			out.songPosition = score.songPosition;
		}
		return out;
	}

	const p1Ids = $derived(resolveNumericIds(overlay.p1.scoresaberId, overlay.p1.platformIds));
	const p2Ids = $derived(resolveNumericIds(overlay.p2.scoresaberId, overlay.p2.platformIds));

	const replayCfg = $derived(overlay.gameplay.replay);
	const compositorEnabled = $derived(
		replayCfg.enabled && !overlay.gameplay.simulateLive && !monitorMode
	);

	const replayPlayers = $derived.by<ReplayPlayer[]>(() => {
		if (!compositorEnabled) return [];
		const list: ReplayPlayer[] = [];
		if (p1Ids.length > 0) {
			list.push({
				id: 'p1',
				playerId: p1Ids[0],
				platformIds: p1Ids,
				x: 0,
				y: 0,
				width: REPLAY_RENDER_WIDTH,
				height: REPLAY_RENDER_HEIGHT,
				settings: REPLAY_RENDER_SETTINGS,
				score: toReplayScoreInput(overlay.gameplay.p1Telemetry)
			});
		}
		if (p2Ids.length > 0) {
			list.push({
				id: 'p2',
				playerId: p2Ids[0],
				platformIds: p2Ids,
				x: COMPOSITOR_P2_X,
				y: 0,
				width: REPLAY_RENDER_WIDTH,
				height: REPLAY_RENDER_HEIGHT,
				settings: REPLAY_RENDER_SETTINGS,
				score: toReplayScoreInput(overlay.gameplay.p2Telemetry)
			});
		}
		return list;
	});

	const hasP1Feed = $derived(compositorEnabled && p1Ids.length > 0);
	const hasP2Feed = $derived(compositorEnabled && p2Ids.length > 0);

	// Reset local compositor readouts whenever the compositor unmounts
	$effect(() => {
		if (replayPlayers.length === 0) {
			compositorReady = false;
			compositorState = null;
			compositorScores = [];
		}
	});

	const p1CompositorEntry = $derived(
		compositorScores.find((p) => p.id === 'p1') ??
			compositorState?.players.find((p) => p.id === 'p1') ??
			null
	);
	const p2CompositorEntry = $derived(
		compositorScores.find((p) => p.id === 'p2') ??
			compositorState?.players.find((p) => p.id === 'p2') ??
			null
	);

	const p1Status = $derived<ReplayPlayerStatus | null>(
		compositorState?.players.find((p) => p.id === 'p1')?.status ?? null
	);
	const p2Status = $derived<ReplayPlayerStatus | null>(
		compositorState?.players.find((p) => p.id === 'p2')?.status ?? null
	);

	function formatStatusBadge(status: ReplayPlayerStatus | null, ready: boolean): string | null {
		if (!ready) return 'CONNECTING';
		if (!status) return 'WAITING';
		if (status === 'watching') return null;
		const labels: Record<ReplayPlayerStatus, string> = {
			connecting: 'CONNECTING',
			waiting: 'WAITING',
			loading: 'LOADING',
			buffering: 'BUFFERING',
			watching: '',
			paused: 'PAUSED',
			reconnecting: 'RECONNECTING',
			error: 'STREAM ERROR'
		};
		return labels[status] || null;
	}

	const p1StatusBadge = $derived(hasP1Feed ? formatStatusBadge(p1Status, compositorReady) : null);
	const p2StatusBadge = $derived(hasP2Feed ? formatStatusBadge(p2Status, compositorReady) : null);

	const activeMap = $derived.by(() => {
		const hash = compositorState?.mapHash?.trim().toUpperCase();
		if (hash) {
			const matched = overlay.maps.find((m) => m.hash.toUpperCase() === hash);
			if (matched) return matched;
		}
		return overlay.maps.find((m) => m.id === overlay.activeMapId) ?? overlay.maps[0] ?? null;
	});

	const hasCompositorScores = $derived(
		p1CompositorEntry?.score !== null && p1CompositorEntry?.score !== undefined
			? true
			: p2CompositorEntry?.score !== null && p2CompositorEntry?.score !== undefined
	);

	const hasRealtimeTelemetry = $derived(
		overlay.gameplay.p1Telemetry.score > 0 ||
			overlay.gameplay.p1Telemetry.accuracy > 0 ||
			overlay.gameplay.p1Telemetry.combo > 0 ||
			overlay.gameplay.p1Telemetry.notesMissed > 0 ||
			overlay.gameplay.p2Telemetry.score > 0 ||
			overlay.gameplay.p2Telemetry.accuracy > 0 ||
			overlay.gameplay.p2Telemetry.combo > 0 ||
			overlay.gameplay.p2Telemetry.notesMissed > 0
	);

	const isLiveMode = $derived(
		overlay.gameplay.simulateLive ||
			hasCompositorScores ||
			Boolean(compositorState?.playing) ||
			(overlay.beatkhana.enabled && hasRealtimeTelemetry)
	);

	const p1Tel = $derived.by<LivePlayerTelemetry>(() => {
		if (overlay.gameplay.simulateLive) {
			return {
				accuracy: 96.42,
				score: 548210,
				combo: 312,
				notesMissed: 0,
				badCuts: 0,
				wallHits: 0,
				bombHits: 0
			};
		}
		if (p1CompositorEntry?.score) {
			return fromReplayScore(p1CompositorEntry.score);
		}
		return overlay.gameplay.p1Telemetry;
	});

	const p2Tel = $derived.by<LivePlayerTelemetry>(() => {
		if (overlay.gameplay.simulateLive) {
			return {
				accuracy: 95.88,
				score: 541090,
				combo: 184,
				notesMissed: 1,
				badCuts: 0,
				wallHits: 0,
				bombHits: 0
			};
		}
		if (p2CompositorEntry?.score) {
			return fromReplayScore(p2CompositorEntry.score);
		}
		return overlay.gameplay.p2Telemetry;
	});

	const p1TotalMisses = $derived(
		p1Tel.notesMissed + p1Tel.badCuts + p1Tel.wallHits + p1Tel.bombHits
	);
	const p2TotalMisses = $derived(
		p2Tel.notesMissed + p2Tel.badCuts + p2Tel.wallHits + p2Tel.bombHits
	);

	// Center-anchored expanding Tug-of-War (+/- 2.5% acc diff reaches full edge)
	const TOW_MAX_DIFF = 2.5;
	const towExtent = $derived.by(() => {
		if (!isLiveMode || (p1Tel.accuracy === 0 && p2Tel.accuracy === 0)) return 0;
		const diff = Math.abs(p1Tel.accuracy - p2Tel.accuracy);
		if (diff <= 0) return 0;
		const normalized = Math.min(1, diff / TOW_MAX_DIFF);
		return Math.sqrt(normalized) * 50;
	});

	const accDiff = $derived(Math.abs(p1Tel.accuracy - p2Tel.accuracy));
	const p1Leading = $derived(p1Tel.accuracy > p2Tel.accuracy);
	const p2Leading = $derived(p2Tel.accuracy > p1Tel.accuracy);
	const towP1Width = $derived(p1Leading ? towExtent : 0);
	const towP2Width = $derived(p2Leading ? towExtent : 0);

	function formatSongTime(sec: number): string {
		const total = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
		const m = Math.floor(total / 60);
		const s = total % 60;
		return `${m}:${String(s).padStart(2, '0')}`;
	}

	const songDuration = $derived.by(() => {
		if (
			compositorState &&
			Number.isFinite(compositorState.duration) &&
			compositorState.duration > 0
		) {
			return compositorState.duration;
		}
		if (activeMap && Number.isFinite(activeMap.duration) && activeMap.duration > 0) {
			return activeMap.duration;
		}
		return 0;
	});

	const songElapsed = $derived.by(() => {
		if (overlay.gameplay.simulateLive) {
			return songDuration > 0 ? Math.round(songDuration * 0.52) : 84;
		}
		let raw = 0;
		if (compositorState && Number.isFinite(compositorState.time) && compositorState.time > 0) {
			raw = compositorState.time;
		} else {
			const candidates = [
				p1CompositorEntry?.time,
				p2CompositorEntry?.time,
				p1Tel.songPosition,
				p2Tel.songPosition,
				overlay.gameplay.p1Telemetry.songPosition,
				overlay.gameplay.p2Telemetry.songPosition
			];
			for (const c of candidates) {
				if (typeof c === 'number' && Number.isFinite(c) && c > raw) {
					raw = c;
				}
			}
		}
		if (songDuration > 0) {
			return Math.max(0, Math.min(songDuration, raw));
		}
		return Math.max(0, raw);
	});

	const songProgressPercent = $derived(
		songDuration > 0 ? Math.max(0, Math.min(100, (songElapsed / songDuration) * 100)) : 0
	);
</script>

<section class="gameplay-scene">
	<MatchHeader
		p1={overlay.p1}
		p2={overlay.p2}
		roundName={overlay.roundName}
		bestOf={overlay.bestOf}
		tournamentShort={overlay.tournamentShort}
		subtitle="Live Gameplay"
	/>

	<!-- Dual Synchronized Replay Compositor Stage -->
	<main class="pov-stage">
		<div class="stage-canvas" style:width={`${STAGE_WIDTH}px`} style:height={`${STAGE_HEIGHT}px`}>
			{#if replayPlayers.length > 0}
				<div
					class="compositor-layer"
					style:width={`${COMPOSITOR_WIDTH}px`}
					style:height={`${COMPOSITOR_HEIGHT}px`}
					style:transform={`scale(${COMPOSITOR_SCALE_X}, ${COMPOSITOR_SCALE_Y})`}
				>
					<ReplayCompositor
						players={replayPlayers}
						syncKind={replayCfg.syncKind}
						waitSeconds={replayCfg.waitSeconds}
						saber={replayCfg.saber}
						lights={replayCfg.lights}
						masterVolume={replayCfg.masterVolume}
						hitsoundVolume={replayCfg.hitsoundVolume}
						disableGameUI={replayCfg.disableGameUI}
						hidePlatform={replayCfg.hidePlatform}
						settings={REPLAY_RENDER_SETTINGS}
						backgroundColor="#000000"
						waitingColor="rgba(255, 255, 255, 0.72)"
						waitingText="Waiting for replay stream"
						syncScores={true}
						scoreRateHz={10}
						width={COMPOSITOR_WIDTH}
						height={COMPOSITOR_HEIGHT}
						onready={(ready) => (compositorReady = ready)}
						onstate={(nextState) => (compositorState = nextState)}
						onscores={(nextScores) => (compositorScores = nextScores)}
					/>
				</div>
			{/if}

			<!-- Pixel-aligned HUD & Frame Overlay -->
			<div class="frames-layer">
				<!-- Player 1 POV Frame -->
				<div
					class="pov-frame p1"
					class:has-feed={hasP1Feed}
					class:leading={isLiveMode && p1Leading}
				>
					{#if !hasP1Feed}
						<div class="pov-corner tl"></div>
						<div class="pov-corner br"></div>
						<div class="pov-placeholder">
							<img src="/saba-mark-white.png" alt="" class="ghost-mark" />
							<span class="placeholder-title display">
								{overlay.gameplay.simulateLive
									? 'Simulated POV Feed'
									: monitorMode && replayCfg.enabled && p1Ids.length > 0
										? 'Replay Compositor Live'
										: !replayCfg.enabled
											? 'Replay Compositor Paused'
											: 'Missing Platform ID'}
							</span>
							<span class="placeholder-sub">
								{overlay.gameplay.simulateLive
									? 'Live HUD preview active'
									: monitorMode && replayCfg.enabled && p1Ids.length > 0
										? `Active on OBS /overlay — ID ${p1Ids[0]}`
										: !replayCfg.enabled
											? 'Enable Replay Compositor in Control Desk'
											: 'Set a numeric ScoreSaber / Steam ID for Player 1'}
							</span>
						</div>
					{/if}

					<div class="pov-label">
						<span class="slot-bar p1-bar"></span>
						<span class="display">{overlay.p1.name}</span>
					</div>

					{#if overlay.gameplay.isReplay && overlay.gameplay.replaySide === 'left'}
						<div class="replay-pill right-top display">REPLAY</div>
					{:else if p1StatusBadge}
						<div class="status-pill right-top" class:is-error={p1Status === 'error'}>
							{p1StatusBadge}
						</div>
					{/if}

					{#if isLiveMode}
						<div class="pov-bottom-hud">
							<div class="combo-chip tabular">
								<span class="combo-val display">{p1Tel.combo}x</span>
								<span class="combo-lbl">Combo</span>
							</div>
							<div class="miss-chip tabular" class:has-miss={p1TotalMisses > 0}>
								{#if p1TotalMisses === 0}
									<span class="fc-tag display">FC</span>
								{:else}
									<span>{p1Tel.notesMissed} miss</span>
									{#if p1Tel.badCuts > 0}
										<span>/ {p1Tel.badCuts} bad</span>
									{/if}
									{#if p1Tel.wallHits + p1Tel.bombHits > 0}
										<span>/ {p1Tel.wallHits + p1Tel.bombHits} obst</span>
									{/if}
								{/if}
							</div>
						</div>
					{/if}
				</div>

				<!-- Player 2 POV Frame -->
				<div
					class="pov-frame p2"
					class:has-feed={hasP2Feed}
					class:leading={isLiveMode && p2Leading}
				>
					{#if !hasP2Feed}
						<div class="pov-corner tl"></div>
						<div class="pov-corner br"></div>
						<div class="pov-placeholder">
							<img src="/saba-mark-white.png" alt="" class="ghost-mark" />
							<span class="placeholder-title display">
								{overlay.gameplay.simulateLive
									? 'Simulated POV Feed'
									: monitorMode && replayCfg.enabled && p2Ids.length > 0
										? 'Replay Compositor Live'
										: !replayCfg.enabled
											? 'Replay Compositor Paused'
											: 'Missing Platform ID'}
							</span>
							<span class="placeholder-sub">
								{overlay.gameplay.simulateLive
									? 'Live HUD preview active'
									: monitorMode && replayCfg.enabled && p2Ids.length > 0
										? `Active on OBS /overlay — ID ${p2Ids[0]}`
										: !replayCfg.enabled
											? 'Enable Replay Compositor in Control Desk'
											: 'Set a numeric ScoreSaber / Steam ID for Player 2'}
							</span>
						</div>
					{/if}

					<div class="pov-label right">
						<span class="display">{overlay.p2.name}</span>
						<span class="slot-bar p2-bar"></span>
					</div>

					{#if overlay.gameplay.isReplay && overlay.gameplay.replaySide === 'right'}
						<div class="replay-pill left-top display">REPLAY</div>
					{:else if p2StatusBadge}
						<div class="status-pill left-top" class:is-error={p2Status === 'error'}>
							{p2StatusBadge}
						</div>
					{/if}

					{#if isLiveMode}
						<div class="pov-bottom-hud right">
							<div class="miss-chip tabular" class:has-miss={p2TotalMisses > 0}>
								{#if p2TotalMisses === 0}
									<span class="fc-tag display">FC</span>
								{:else}
									<span>{p2Tel.notesMissed} miss</span>
									{#if p2Tel.badCuts > 0}
										<span>/ {p2Tel.badCuts} bad</span>
									{/if}
									{#if p2Tel.wallHits + p2Tel.bombHits > 0}
										<span>/ {p2Tel.wallHits + p2Tel.bombHits} obst</span>
									{/if}
								{/if}
							</div>
							<div class="combo-chip tabular">
								<span class="combo-val display">{p2Tel.combo}x</span>
								<span class="combo-lbl">Combo</span>
							</div>
						</div>
					{/if}
				</div>
			</div>
		</div>
	</main>

	<!-- Center-Anchored Expanding Tug-of-War Accuracy Bar -->
	<div class="tow-strip">
		<div class="tow-bar">
			<div class="tow-fill p1" style="width: {towP1Width}%;"></div>
			<div class="tow-fill p2" style="width: {towP2Width}%;"></div>
			<div class="tow-center-tick"></div>
		</div>
	</div>

	<!-- Bottom Live Score & Active Map HUD -->
	<footer class="gameplay-hud">
		<div class="hud-score left tabular">
			<div class="hud-acc-row">
				<span class="hud-acc display" class:live={isLiveMode} class:lead={isLiveMode && p1Leading}>
					{isLiveMode ? `${p1Tel.accuracy.toFixed(2)}%` : '--.--%'}
				</span>
				{#if isLiveMode && p1Leading && accDiff > 0}
					<span class="lead-delta">+{accDiff.toFixed(2)}%</span>
				{/if}
			</div>
			<div class="hud-meta">
				{#if overlay.gameplay.isReplay && overlay.gameplay.replaySide === 'left' && overlay.gameplay.toBeatAccuracy > 0}
					<span class="to-beat">
						To Beat: {overlay.gameplay.toBeatAccuracy.toFixed(2)}% ({overlay.gameplay.toBeatScore.toLocaleString()})
					</span>
				{:else if isLiveMode}
					<span>{p1Tel.score.toLocaleString()} pts</span>
				{:else}
					<span>0 misses / 0x combo</span>
				{/if}
			</div>
		</div>

		{#if activeMap}
			<div class="now-playing">
				<img src={activeMap.coverUrl} alt={activeMap.songName} class="np-cover" />
				<div class="np-info">
					<div class="np-title display">{activeMap.songName}</div>
					<div class="np-sub">
						{activeMap.songAuthorName} — Mapped by {activeMap.levelAuthorName}
					</div>
				</div>
				<div class="np-badges">
					{#if activeMap.modifiers && activeMap.modifiers.length > 0}
						<div class="np-mod tabular">{activeMap.modifiers.join(' + ')}</div>
					{/if}
					<div class="np-badge tabular">
						{activeMap.difficulty === 'ExpertPlus' ? 'Expert+' : activeMap.difficulty}
					</div>
				</div>
			</div>
		{:else}
			<div class="now-playing empty">No active map selected</div>
		{/if}

		<div class="hud-score right tabular">
			<div class="hud-acc-row right">
				{#if isLiveMode && p2Leading && accDiff > 0}
					<span class="lead-delta">+{accDiff.toFixed(2)}%</span>
				{/if}
				<span class="hud-acc display" class:live={isLiveMode} class:lead={isLiveMode && p2Leading}>
					{isLiveMode ? `${p2Tel.accuracy.toFixed(2)}%` : '--.--%'}
				</span>
			</div>
			<div class="hud-meta">
				{#if overlay.gameplay.isReplay && overlay.gameplay.replaySide === 'right' && overlay.gameplay.toBeatAccuracy > 0}
					<span class="to-beat">
						To Beat: {overlay.gameplay.toBeatAccuracy.toFixed(2)}% ({overlay.gameplay.toBeatScore.toLocaleString()})
					</span>
				{:else if isLiveMode}
					<span>{p2Tel.score.toLocaleString()} pts</span>
				{:else}
					<span>0 misses / 0x combo</span>
				{/if}
			</div>
		</div>
	</footer>

	<!-- Bottom Song Progress Bar -->
	<div class="progress-footer tabular">
		<span class="progress-time" class:live={isLiveMode && songElapsed > 0}>
			{formatSongTime(songElapsed)}
		</span>
		<div class="progress-track">
			<div class="progress-fill" style="width: {songProgressPercent}%;"></div>
		</div>
		<span class="progress-time total">
			{songDuration > 0 ? formatSongTime(songDuration) : '--:--'}
		</span>
	</div>
</section>

<style>
	.gameplay-scene {
		width: 1920px;
		height: 1080px;
		background: #000000;
		color: #ffffff;
		display: grid;
		grid-template-rows: 128px 1fr 16px 146px 26px;
		overflow: hidden;
	}

	.pov-stage {
		padding: 16px 12px;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		position: relative;
		overflow: hidden;
		background: #000000;
	}

	.stage-canvas {
		position: relative;
		flex-shrink: 0;
		overflow: hidden;
		clip-path: inset(0);
		isolation: isolate;
		z-index: 2;
	}

	.compositor-layer {
		position: absolute;
		top: 0;
		left: 0;
		z-index: 1;
		transform-origin: 0 0;
		overflow: hidden;
	}

	.frames-layer {
		position: absolute;
		inset: 0;
		z-index: 2;
		display: grid;
		grid-template-columns: 940px 940px;
		gap: 16px;
		pointer-events: none;
	}

	.pov-frame {
		width: 940px;
		height: 720px;
		background: #080808;
		border: 2px solid rgba(255, 255, 255, 0.28);
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		transition: border-color 240ms var(--ease-snap);
	}

	.pov-frame.has-feed {
		background: transparent;
	}

	.pov-frame.leading {
		border-color: #ffffff;
	}

	.pov-frame.p1 {
		border-top: 4px solid var(--accent-p1);
	}

	.pov-frame.p2 {
		border-top: 4px solid var(--accent-p2);
	}

	.pov-corner {
		position: absolute;
		width: 24px;
		height: 24px;
		border-color: #ffffff;
		pointer-events: none;
	}

	.pov-corner.tl {
		top: 12px;
		left: 12px;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
	}

	.pov-corner.br {
		bottom: 12px;
		right: 12px;
		border-bottom: 2px solid #ffffff;
		border-right: 2px solid #ffffff;
	}

	.pov-label {
		position: absolute;
		top: 22px;
		left: 24px;
		display: flex;
		align-items: center;
		gap: 10px;
		background: rgba(0, 0, 0, 0.9);
		border: 1.5px solid #ffffff;
		padding: 6px 14px;
		font-size: 16px;
		font-weight: 700;
		z-index: 5;
	}

	.pov-label.right {
		left: auto;
		right: 24px;
	}

	.slot-bar {
		width: 8px;
		height: 18px;
	}

	.p1-bar {
		background: var(--accent-p1);
	}

	.p2-bar {
		background: var(--accent-p2);
	}

	.replay-pill {
		position: absolute;
		top: 22px;
		background: var(--accent-ban);
		color: #ffffff;
		font-size: 13px;
		font-weight: 900;
		letter-spacing: 0.08em;
		padding: 7px 14px;
		z-index: 6;
	}

	.replay-pill.right-top,
	.status-pill.right-top {
		right: 24px;
	}

	.replay-pill.left-top,
	.status-pill.left-top {
		left: 24px;
	}

	.status-pill {
		position: absolute;
		top: 22px;
		background: rgba(0, 0, 0, 0.88);
		border: 1.5px solid rgba(255, 255, 255, 0.45);
		color: rgba(255, 255, 255, 0.86);
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0.08em;
		padding: 6px 12px;
		z-index: 6;
	}

	.status-pill.is-error {
		border-color: var(--accent-ban);
		color: #f39a9a;
	}

	.pov-bottom-hud {
		position: absolute;
		bottom: 18px;
		left: 24px;
		right: 24px;
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		z-index: 6;
		pointer-events: none;
	}

	.combo-chip {
		background: rgba(0, 0, 0, 0.88);
		border: 1.5px solid #ffffff;
		padding: 6px 14px;
		display: flex;
		align-items: baseline;
		gap: 8px;
	}

	.combo-val {
		font-size: 22px;
		font-weight: 900;
		color: #ffffff;
	}

	.combo-lbl {
		font-size: 12px;
		color: var(--ink-secondary);
	}

	.miss-chip {
		background: rgba(0, 0, 0, 0.88);
		border: 1.5px solid rgba(255, 255, 255, 0.5);
		padding: 6px 12px;
		font-size: 14px;
		font-weight: 700;
		color: #ffffff;
		display: flex;
		gap: 6px;
	}

	.miss-chip.has-miss {
		border-color: var(--accent-ban);
		color: #f39a9a;
	}

	.fc-tag {
		font-size: 13px;
		font-weight: 900;
		color: #ffffff;
	}

	.pov-placeholder {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 14px;
		text-align: center;
	}

	.ghost-mark {
		width: 96px;
		height: auto;
		opacity: 0.16;
	}

	.placeholder-title {
		font-size: 24px;
		font-weight: 700;
		color: rgba(255, 255, 255, 0.72);
	}

	.placeholder-sub {
		font-size: 15px;
		color: var(--ink-muted);
	}

	/* Center-Anchored Expanding Tug of War */
	.tow-strip {
		padding: 0 12px;
		display: flex;
		align-items: center;
		position: relative;
		z-index: 10;
		background: #000000;
	}

	.tow-bar {
		width: 100%;
		height: 10px;
		background: rgba(255, 255, 255, 0.14);
		position: relative;
		overflow: hidden;
	}

	.tow-fill {
		position: absolute;
		top: 0;
		bottom: 0;
		transition: width 180ms linear;
	}

	.tow-fill.p1 {
		right: 50%;
		background: var(--accent-p1);
	}

	.tow-fill.p2 {
		left: 50%;
		background: var(--accent-p2);
	}

	.tow-center-tick {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 50%;
		width: 3px;
		transform: translateX(-50%);
		background: #ffffff;
		z-index: 3;
	}

	/* Bottom HUD */
	.gameplay-hud {
		border-top: 2px solid #ffffff;
		padding: 0 40px;
		display: grid;
		grid-template-columns: 1fr 680px 1fr;
		align-items: center;
		gap: 28px;
		background: #000000;
		position: relative;
		z-index: 10;
	}

	.hud-score {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.hud-score.right {
		align-items: flex-end;
	}

	.hud-acc-row {
		display: flex;
		align-items: baseline;
		gap: 14px;
	}

	.hud-acc-row.right {
		justify-content: flex-end;
	}

	.hud-acc {
		font-size: 50px;
		font-weight: 900;
		line-height: 1;
		color: rgba(255, 255, 255, 0.55);
	}

	.hud-acc.live {
		color: rgba(255, 255, 255, 0.78);
	}

	.hud-acc.lead {
		color: #ffffff;
	}

	.lead-delta {
		background: var(--accent-pick);
		color: #ffffff;
		font-size: 15px;
		font-weight: 700;
		padding: 3px 9px;
	}

	.hud-meta {
		font-size: 16px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	.to-beat {
		color: #f2cf7e;
		font-weight: 700;
	}

	.now-playing {
		display: flex;
		align-items: center;
		gap: 18px;
		border: 2px solid rgba(255, 255, 255, 0.35);
		padding: 12px 18px;
		background: #0b0b0b;
	}

	.now-playing.empty {
		justify-content: center;
		color: var(--ink-muted);
		height: 104px;
	}

	.np-cover {
		width: 78px;
		height: 78px;
		object-fit: cover;
		border: 1.5px solid #ffffff;
		flex-shrink: 0;
	}

	.np-info {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.np-title {
		font-size: 20px;
		font-weight: 700;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.np-sub {
		font-size: 14px;
		color: var(--ink-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.np-badges {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
	}

	.np-mod {
		border: 1.5px solid #ffffff;
		color: #ffffff;
		font-size: 13px;
		font-weight: 900;
		padding: 5px 10px;
	}

	.np-badge {
		background: #ffffff;
		color: #000000;
		font-size: 13px;
		font-weight: 700;
		padding: 6px 12px;
		flex-shrink: 0;
	}

	/* Bottom Song Progress Bar */
	.progress-footer {
		padding: 0 40px 6px;
		display: grid;
		grid-template-columns: auto 1fr auto;
		align-items: center;
		gap: 14px;
		background: #000000;
		position: relative;
		z-index: 10;
	}

	.progress-track {
		height: 6px;
		background: rgba(255, 255, 255, 0.16);
		overflow: hidden;
	}

	.progress-fill {
		height: 100%;
		background: #ffffff;
		transition: width 180ms linear;
	}

	.progress-time {
		font-size: 13px;
		font-weight: 700;
		color: var(--ink-muted);
		min-width: 40px;
	}

	.progress-time.live {
		color: #ffffff;
	}

	.progress-time.total {
		text-align: right;
	}

	@media (prefers-reduced-motion: reduce) {
		.tow-fill,
		.progress-fill,
		.pov-frame {
			transition: none;
		}
	}
</style>
