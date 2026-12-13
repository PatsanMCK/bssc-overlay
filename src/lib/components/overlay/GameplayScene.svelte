<script lang="ts">
	import { shouldShowCastersDock } from '$lib/casters';
	import {
		collectNumericIds,
		formatAcc,
		formatDifficulty,
		formatDuration as formatSongTime,
		formatScore,
		normalizeAccuracy
	} from '$lib/format';
	import { computeTugOfWar, hasReplayToBeat } from '$lib/overlayLogic';
	import type { DiscordCastersLive, LivePlayerTelemetry, OverlayState, PlayerInfo } from '$lib/types';
	import CastersDock from './CastersDock.svelte';
	import MatchHeader from './MatchHeader.svelte';
	import SabaMark from './SabaMark.svelte';
	import ReplayCompositor, {
		type ReplayCompositorState,
		type ReplayPlayer,
		type ReplayPlayerScore,
		type ReplayPlayerStatus,
		type ReplayScore
	} from './ReplayCompositor.svelte';

	let {
		state: overlay,
		castersLive,
		monitorMode = false
	}: { state: OverlayState; castersLive?: DiscordCastersLive; monitorMode?: boolean } = $props();

	const showCasters = $derived(shouldShowCastersDock(castersLive, overlay.casters, 'gameplay'));

	// Maximized dual-tile pixel geometry inside the 1920x1080 broadcast frame
	// Stage inner width = 1920 - 24 (12px L/R margin) = 1896px
	// Two tiles of 940x720 with a 16px center gap (940 + 16 + 940 = 1896)
	const STAGE_WIDTH = 1896;
	const STAGE_HEIGHT = 720;
	const TILE_WIDTH = 940;
	const TILE_HEIGHT = 720;
	const TILE_GAP = 16;

	// Native 1410x1080 supersampling per live replay inside ChroViewer on OBS,
	// dropping to native 940x720 (1x) in Monitor Mode.
	const renderWidth = $derived(monitorMode ? TILE_WIDTH : 1410);
	const renderHeight = $derived(monitorMode ? TILE_HEIGHT : 1080);
	const compositorScaleX = $derived(TILE_WIDTH / renderWidth);
	const compositorScaleY = $derived(TILE_HEIGHT / renderHeight);
	const compositorP2X = $derived(Math.round((TILE_WIDTH + TILE_GAP) / compositorScaleX));
	const compositorWidth = $derived(compositorP2X + renderWidth);
	const compositorHeight = $derived(renderHeight);
	const replayRenderSettings = $derived({
		renderScale: 1,
		outputWidth: renderWidth,
		outputHeight: renderHeight,
		useMapEnvironment: false,
		preferReplayEnvironment: false,
		overrideEnvironment: true,
		environmentOverrideId: 'DefaultEnvironment',
		staticLights: true
	});

	let compositorReady = $state(false);
	let compositorState = $state<ReplayCompositorState | null>(null);
	let compositorScores = $state<ReplayPlayerScore[]>([]);

	function toReplayScoreInput(tel: LivePlayerTelemetry | null | undefined): ReplayScore | null {
		if (!tel) return null;
		const score = tel.score ?? 0;
		const accuracy = tel.accuracy ?? 0;
		const combo = tel.combo ?? 0;
		const notesMissed = tel.notesMissed ?? 0;
		const badCuts = tel.badCuts ?? 0;
		const wallHits = tel.wallHits ?? 0;
		const bombHits = tel.bombHits ?? 0;
		const hasData =
			score > 0 ||
			accuracy > 0 ||
			combo > 0 ||
			notesMissed > 0 ||
			badCuts > 0 ||
			wallHits > 0 ||
			bombHits > 0 ||
			tel.songPosition !== undefined;
		if (!hasData) return null;
		const out: ReplayScore = {
			score,
			accuracy: Math.max(0, Math.min(1, accuracy / 100)),
			combo,
			notesMissed,
			badCuts,
			wallHits,
			bombHits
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

	const p1Ids = $derived(collectNumericIds(overlay.p1.scoresaberId, overlay.p1.platformIds));
	const p2Ids = $derived(collectNumericIds(overlay.p2.scoresaberId, overlay.p2.platformIds));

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
				width: renderWidth,
				height: renderHeight
			});
		}
		if (p2Ids.length > 0) {
			list.push({
				id: 'p2',
				playerId: p2Ids[0],
				platformIds: p2Ids,
				x: compositorP2X,
				y: 0,
				width: renderWidth,
				height: renderHeight
			});
		}
		return list;
	});

	const replayScoresById = $derived.by<Partial<Record<string, ReplayScore | null>>>(() => {
		if (!compositorEnabled) return {};
		return {
			p1: toReplayScoreInput(overlay.gameplay.p1Telemetry),
			p2: toReplayScoreInput(overlay.gameplay.p2Telemetry)
		};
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

	const STATUS_LABELS: Record<ReplayPlayerStatus, string> = {
		connecting: 'CONNECTING',
		waiting: 'WAITING',
		loading: 'LOADING',
		buffering: 'BUFFERING',
		watching: '',
		paused: 'PAUSED',
		reconnecting: 'RECONNECTING',
		error: 'STREAM ERROR'
	};

	const SIM_P1_TEL: LivePlayerTelemetry = {
		accuracy: 96.42,
		score: 548210,
		combo: 312,
		notesMissed: 0,
		badCuts: 0,
		wallHits: 0,
		bombHits: 0
	};

	const SIM_P2_TEL: LivePlayerTelemetry = {
		accuracy: 95.88,
		score: 541090,
		combo: 184,
		notesMissed: 1,
		badCuts: 0,
		wallHits: 0,
		bombHits: 0
	};

	function formatStatusBadge(status: ReplayPlayerStatus | null, ready: boolean): string | null {
		if (!ready) return 'CONNECTING';
		if (!status) return 'WAITING';
		return status === 'watching' ? null : STATUS_LABELS[status] || null;
	}

	function resolveTelemetry(
		sim: LivePlayerTelemetry,
		entry: ReplayPlayerScore | null,
		fallback: LivePlayerTelemetry
	): LivePlayerTelemetry {
		if (overlay.gameplay.simulateLive) return sim;
		if (entry?.score) return fromReplayScore(entry.score);
		return fallback;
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
		(overlay.gameplay.p1Telemetry.score ?? 0) > 0 ||
			(overlay.gameplay.p1Telemetry.accuracy ?? 0) > 0 ||
			(overlay.gameplay.p1Telemetry.combo ?? 0) > 0 ||
			(overlay.gameplay.p1Telemetry.notesMissed ?? 0) > 0 ||
			(overlay.gameplay.p2Telemetry.score ?? 0) > 0 ||
			(overlay.gameplay.p2Telemetry.accuracy ?? 0) > 0 ||
			(overlay.gameplay.p2Telemetry.combo ?? 0) > 0 ||
			(overlay.gameplay.p2Telemetry.notesMissed ?? 0) > 0
	);

	const isLiveMode = $derived(
		overlay.gameplay.simulateLive ||
			hasCompositorScores ||
			Boolean(compositorState?.playing) ||
			(overlay.beatkhana.enabled && hasRealtimeTelemetry)
	);

	const p1Tel = $derived(resolveTelemetry(SIM_P1_TEL, p1CompositorEntry, overlay.gameplay.p1Telemetry));
	const p2Tel = $derived(resolveTelemetry(SIM_P2_TEL, p2CompositorEntry, overlay.gameplay.p2Telemetry));

	const p1TotalMisses = $derived(
		(p1Tel.notesMissed ?? 0) + (p1Tel.badCuts ?? 0) + (p1Tel.wallHits ?? 0) + (p1Tel.bombHits ?? 0)
	);
	const p2TotalMisses = $derived(
		(p2Tel.notesMissed ?? 0) + (p2Tel.badCuts ?? 0) + (p2Tel.wallHits ?? 0) + (p2Tel.bombHits ?? 0)
	);

	// Center-anchored expanding Tug-of-War (+/- 2.5% acc diff reaches full edge)
	const tow = $derived(computeTugOfWar(p1Tel.accuracy ?? 0, p2Tel.accuracy ?? 0, isLiveMode));
	const accDiff = $derived(tow.diff);
	const p1Leading = $derived(tow.leading === 'p1');
	const p2Leading = $derived(tow.leading === 'p2');
	const towP1Width = $derived(tow.p1Width);
	const towP2Width = $derived(tow.p2Width);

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
					style:width={`${compositorWidth}px`}
					style:height={`${compositorHeight}px`}
					style:transform={`scale(${compositorScaleX}, ${compositorScaleY})`}
				>
					<ReplayCompositor
						players={replayPlayers}
						scoresById={replayScoresById}
						syncKind={replayCfg.syncKind}
						waitSeconds={replayCfg.waitSeconds}
						saber={replayCfg.saber}
						lights="static"
						masterVolume={replayCfg.masterVolume}
						hitsoundVolume={replayCfg.hitsoundVolume}
						disableGameUI={replayCfg.disableGameUI}
						hidePlatform={replayCfg.hidePlatform}
						settings={replayRenderSettings}
						backgroundColor="#000000"
						waitingColor="rgba(255, 255, 255, 0.72)"
						waitingText="Waiting for replay stream"
						syncScores={true}
						scoreRateHz={10}
						width={compositorWidth}
						height={compositorHeight}
						onready={(ready) => (compositorReady = ready)}
						onstate={(nextState) => (compositorState = nextState)}
						onscores={(nextScores) => (compositorScores = nextScores)}
					/>
				</div>
			{/if}

			{#snippet povFrame(
				slot: 'p1' | 'p2',
				player: PlayerInfo,
				ids: string[],
				hasFeed: boolean,
				leading: boolean,
				status: ReplayPlayerStatus | null,
				statusBadge: string | null,
				tel: LivePlayerTelemetry,
				totalMisses: number
			)}
				{@const isRight = slot === 'p2'}
				{@const side = isRight ? 'right' : 'left'}
				{@const pillPos = isRight ? 'left-top' : 'right-top'}
				<div class="pov-frame {slot}" class:has-feed={hasFeed} class:leading={isLiveMode && leading}>
					{#if !hasFeed}
						<div class="pov-corner tl"></div>
						<div class="pov-corner br"></div>
						<div class="pov-placeholder">
							<SabaMark variant="light" class="ghost-mark" />
							<span class="placeholder-title display">
								{overlay.gameplay.simulateLive
									? 'Simulated POV Feed'
									: monitorMode && replayCfg.enabled && ids.length > 0
										? 'Replay Compositor Live'
										: !replayCfg.enabled
											? 'Replay Compositor Paused'
											: 'Missing Platform ID'}
							</span>
							<span class="placeholder-sub">
								{overlay.gameplay.simulateLive
									? 'Live HUD preview active'
									: monitorMode && replayCfg.enabled && ids.length > 0
										? `Active on OBS /overlay — ID ${ids[0]}`
										: !replayCfg.enabled
											? 'Enable Replay Compositor in Control Desk'
											: `Set a numeric ScoreSaber / Steam ID for Player ${isRight ? 2 : 1}`}
							</span>
						</div>
					{/if}

					<div class="pov-label" class:right={isRight}>
						{#if !isRight}<span class="slot-bar p1-bar"></span>{/if}
						<span class="display">{player.name}</span>
						{#if isRight}<span class="slot-bar p2-bar"></span>{/if}
					</div>

					{#if overlay.gameplay.isReplay && overlay.gameplay.replaySide === side}
						<div class="replay-pill {pillPos} display">Replay</div>
					{:else if statusBadge}
						<div class="status-pill {pillPos}" class:is-error={status === 'error'}>
							{statusBadge}
						</div>
					{/if}

					{#if isLiveMode}
						<div class="pov-bottom-hud" class:right={isRight}>
							{#if !isRight}
								<div class="combo-chip tabular">
									<span class="combo-val display">{tel.combo}x</span>
									<span class="combo-lbl">Combo</span>
								</div>
							{/if}
							<div class="miss-chip tabular" class:has-miss={totalMisses > 0}>
								{#if totalMisses === 0}
									<span class="fc-tag display">FC</span>
								{:else}
									<span>{tel.notesMissed} miss</span>
									{#if tel.badCuts > 0}
										<span>/ {tel.badCuts} bad</span>
									{/if}
									{#if tel.wallHits + tel.bombHits > 0}
										<span>/ {tel.wallHits + tel.bombHits} obst</span>
									{/if}
								{/if}
							</div>
							{#if isRight}
								<div class="combo-chip tabular">
									<span class="combo-val display">{tel.combo}x</span>
									<span class="combo-lbl">Combo</span>
								</div>
							{/if}
						</div>
					{/if}
				</div>
			{/snippet}

			<!-- Pixel-aligned HUD & Frame Overlay -->
			<div class="frames-layer">
				{@render povFrame('p1', overlay.p1, p1Ids, hasP1Feed, p1Leading, p1Status, p1StatusBadge, p1Tel, p1TotalMisses)}
				{@render povFrame('p2', overlay.p2, p2Ids, hasP2Feed, p2Leading, p2Status, p2StatusBadge, p2Tel, p2TotalMisses)}
			</div>
		</div>
	</main>

	<!-- Center-Anchored Expanding Tug-of-War Accuracy Bar -->
	<div class="tow-strip">
		<div class="tow-bar">
			<div class="tow-fill p1" style:transform={`scaleX(${towP1Width / 50})`}></div>
			<div class="tow-fill p2" style:transform={`scaleX(${towP2Width / 50})`}></div>
			<div class="tow-center-tick"></div>
		</div>
	</div>

	{#snippet hudScore(side: 'left' | 'right', tel: LivePlayerTelemetry, leading: boolean)}
		<div class="hud-score {side} tabular">
			<div class="hud-acc-row" class:right={side === 'right'}>
				<span class="hud-acc display" class:live={isLiveMode} class:lead={isLiveMode && leading}>
					{isLiveMode ? `${formatAcc(tel.accuracy)}%` : '--.--%'}
				</span>
			</div>
			<div class="hud-meta" class:right={side === 'right'}>
				{#if side === 'right' && isLiveMode && leading && accDiff > 0}
					<span class="lead-delta">+{formatAcc(accDiff)}%</span>
				{/if}
				{#if overlay.gameplay.isReplay && overlay.gameplay.replaySide === side && hasReplayToBeat(overlay.gameplay)}
					<span class="to-beat">
						To Beat: {formatAcc(overlay.gameplay.toBeatAccuracy)}% ({formatScore(overlay.gameplay.toBeatScore)})
					</span>
				{:else if isLiveMode}
					<span>{formatScore(tel.score)} pts</span>
				{:else}
					<span>0 misses / 0x combo</span>
				{/if}
				{#if side === 'left' && isLiveMode && leading && accDiff > 0}
					<span class="lead-delta">+{formatAcc(accDiff)}%</span>
				{/if}
			</div>
		</div>
	{/snippet}

	<!-- Bottom Live Score, Active Map & Dedicated Commentary Bay -->
	<footer class="gameplay-hud" class:has-casters={showCasters}>
		<div class="hud-side left">
			{@render hudScore('left', p1Tel, p1Leading)}
			{#if showCasters}
				<div class="casters-bay">
					<CastersDock settings={overlay.casters} live={castersLive} scene="gameplay" variant="bay" />
				</div>
			{/if}
		</div>

		{#if activeMap}
			<div class="now-playing">
				{#if activeMap.coverUrl}
					<img src={activeMap.coverUrl} alt={activeMap.songName} class="np-cover" />
				{/if}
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
					<div class="np-badge tabular">{formatDifficulty(activeMap.difficulty)}</div>
				</div>
			</div>
		{:else}
			<div class="now-playing empty">No active map selected</div>
		{/if}

		{@render hudScore('right', p2Tel, p2Leading)}
	</footer>

	<!-- Bottom Song Progress Bar -->
	<div class="progress-footer tabular">
		<span class="progress-time" class:live={isLiveMode && songElapsed > 0}>
			{formatSongTime(songElapsed)}
		</span>
		<div class="progress-track">
			<div class="progress-fill" style:transform={`scaleX(${songProgressPercent / 100})`}></div>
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
		background: var(--bg-ground);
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
		background: var(--bg-ground);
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
		background: var(--bg-plate);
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
		background: var(--accent-protect);
		color: var(--ink-on-invert);
		font-size: 13px;
		font-weight: 900;
		letter-spacing: 0.04em;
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
		color: var(--ink-danger);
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
		color: var(--ink-danger);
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

	:global(.ghost-mark) {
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
		background: var(--bg-ground);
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
		width: 50%;
		transition: transform 180ms linear;
	}

	.tow-fill.p1 {
		right: 50%;
		transform-origin: right center;
		background: var(--accent-p1);
	}

	.tow-fill.p2 {
		left: 50%;
		transform-origin: left center;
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
		padding: 0 36px;
		display: grid;
		grid-template-columns: 1fr 680px 1fr;
		align-items: center;
		gap: 20px;
		background: var(--bg-ground);
		position: relative;
		z-index: 10;
	}

	.gameplay-hud.has-casters {
		padding: 0 28px;
		grid-template-columns: 1fr 480px 1fr;
	}

	.hud-side.left {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		min-width: 0;
	}

	.casters-bay {
		flex: 0 1 312px;
		max-width: 312px;
		min-width: 0;
		display: flex;
		align-items: center;
	}

	.hud-score {
		display: flex;
		flex-direction: column;
		gap: 6px;
		flex-shrink: 0;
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

	.gameplay-hud.has-casters .hud-acc {
		font-size: 44px;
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
		font-size: 13.5px;
		font-weight: 700;
		padding: 2px 8px;
		line-height: 1.2;
		white-space: nowrap;
	}

	.hud-meta {
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: 16px;
		font-weight: 600;
		color: var(--ink-secondary);
		white-space: nowrap;
	}

	.gameplay-hud.has-casters .hud-meta {
		font-size: 14.5px;
	}

	.hud-meta.right {
		justify-content: flex-end;
	}

	.to-beat {
		color: var(--ink-protect);
		font-weight: 700;
	}

	.now-playing {
		display: flex;
		align-items: center;
		gap: 18px;
		border: 2px solid rgba(255, 255, 255, 0.35);
		padding: 12px 18px;
		background: var(--bg-plate);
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
		font-weight: 800;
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
		background: var(--bg-ground);
		position: relative;
		z-index: 10;
	}

	.progress-track {
		height: 6px;
		background: rgba(255, 255, 255, 0.16);
		overflow: hidden;
	}

	.progress-fill {
		width: 100%;
		height: 100%;
		transform-origin: left center;
		background: #ffffff;
		transition: transform 180ms linear;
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
</style>
