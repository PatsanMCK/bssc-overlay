<script lang="ts">
	import { shouldShowCastersDock } from '$lib/casters';
	import { formatDifficulty, formatDuration, formatScore } from '$lib/format';
	import { computeWaitingCountdownSec, formatWaitingCountdown } from '$lib/overlayLogic';
	import BroadcastTopBar from '$lib/components/overlay/BroadcastTopBar.svelte';
	import CastersDock from '$lib/components/overlay/CastersDock.svelte';
	import SabaMark from '$lib/components/overlay/SabaMark.svelte';
	import type { DiscordCastersLive, OverlayState, PlayerInfo } from '$lib/types';
	import LightshowStage from './LightshowStage.svelte';
	import type {
		LightshowMapEntry,
		LightshowNowPlaying,
		LightshowPlaybackMode
	} from './types';

	let {
		state: overlay,
		castersLive,
		queue,
		loop = true,
		playbackMode = 'order',
		masterVolume = 0.75,
		useMapEnvironment = true,
		reloadNonce = 0
	}: {
		state: OverlayState;
		castersLive?: DiscordCastersLive;
		queue: readonly LightshowMapEntry[];
		loop?: boolean;
		playbackMode?: LightshowPlaybackMode;
		masterVolume?: number;
		useMapEnvironment?: boolean;
		reloadNonce?: number;
	} = $props();

	const showCasters = $derived(shouldShowCastersDock(castersLive, overlay.casters, 'waiting'));

	let nowMs = $state(Date.now());
	let nowPlaying = $state<LightshowNowPlaying | null>(null);

	$effect(() => {
		const cd = overlay.waiting.countdown;
		cd.startedAtMs;
		cd.targetTimeMs;
		if (!cd.running) return;
		const initialNow = Date.now();
		nowMs = initialNow;
		if (computeWaitingCountdownSec(cd, initialNow) <= 0) return;
		const timer = setInterval(() => {
			const now = Date.now();
			nowMs = now;
			if (computeWaitingCountdownSec(cd, now) <= 0) {
				clearInterval(timer);
			}
		}, 1000);
		return () => clearInterval(timer);
	});

	const effectiveSeconds = $derived(computeWaitingCountdownSec(overlay.waiting.countdown, nowMs));
	const countdownDisplay = $derived(formatWaitingCountdown(effectiveSeconds));
</script>

<section class="waiting-proto-scene">
	<BroadcastTopBar
		tournamentName={overlay.tournamentName}
		roundName={overlay.roundName}
		bestOf={overlay.bestOf}
	/>

	{#snippet playerCard(slot: 'p1' | 'p2', player: PlayerInfo)}
		<article class="player-card {slot}">
			<div class="player-accent {slot}-accent" aria-hidden="true"></div>

			<div class="player-head">
				<span class="side-dot {slot}-dot"></span>
				<span class="seed-label tabular">Seed #{player.seed}</span>
				<span class="country-chip">{player.country}</span>
			</div>

			<div class="player-body">
				<div class="portrait-wrap {slot}-portrait">
					{#if player.avatarUrl}
						<img src={player.avatarUrl} alt={player.name} />
					{/if}
					<div class="portrait-corner"></div>
				</div>

				<div class="player-meta">
					<h2 class="player-name display">{player.name}</h2>
					<div class="pp-block tabular">
						<span class="pp-val display">{formatScore(Math.round(Number(player.pp) || 0))}</span>
						<span class="pp-label">
							{player.source === 'beatleader' ? 'BeatLeader PP' : 'ScoreSaber PP'}
						</span>
					</div>
				</div>
			</div>
		</article>
	{/snippet}

	<main class="stage-grid">
		<aside class="matchup-rail" aria-label="Matchup">
			{@render playerCard('p1', overlay.p1)}

			<div class="vs-divider">
				<span class="vs-rule"></span>
				<div class="vs-seal">
					<span class="vs-headline">{overlay.waiting.headline}</span>
					<div class="vs-center-row">
						<span class="vs-stamp display">VS</span>
						<div class="vs-frog-wrap">
							<SabaMark class="vs-frog" />
						</div>
					</div>
				</div>
				<span class="vs-rule"></span>
			</div>

			{@render playerCard('p2', overlay.p2)}
		</aside>

		<div class="viewer-column">
			<LightshowStage
				entries={queue}
				{loop}
				{playbackMode}
				{masterVolume}
				{useMapEnvironment}
				{reloadNonce}
				onnowplaying={(song) => {
					nowPlaying = song;
				}}
			/>

			{#if queue.length > 0}
				<div class="zen-badge">
					<span class="zen-pill display">Zen Lightshow</span>
					<span class="zen-meta tabular">
						{queue.length} {queue.length === 1 ? 'map' : 'maps'} ·
						{playbackMode === 'random' ? 'Shuffle' : 'Order'}
					</span>
				</div>
			{/if}
		</div>
	</main>

	<footer class="bottom-dock" class:has-casters={showCasters}>
		<div class="countdown-zone">
			<div class="countdown-meta">
				<span class="live-square" class:running={overlay.waiting.countdown.running}></span>
				<span class="countdown-label">{overlay.waiting.countdown.label}</span>
			</div>
			<div
				class="countdown-digits display tabular"
				class:has-hours={countdownDisplay.hasHours}
				class:is-long={countdownDisplay.isLong}
			>
				{countdownDisplay.text}
			</div>
		</div>

		<div class="now-playing-strip">
			{#if nowPlaying}
				<div class="np-cover">
					{#if nowPlaying.coverUrl}
						<img src={nowPlaying.coverUrl} alt={nowPlaying.name} />
					{:else}
						<span class="np-cover-fallback display">LS</span>
					{/if}
				</div>

				<div class="np-details">
					<div class="np-top-row">
						<span class="np-kicker">Now Playing</span>
						{#if nowPlaying.key}
							<span class="np-key tabular">!bsr {nowPlaying.key}</span>
						{/if}
						<span class="np-diff display">{formatDifficulty(nowPlaying.difficulty)}</span>
						{#if nowPlaying.characteristic && nowPlaying.characteristic !== 'Standard'}
							<span class="np-char">{nowPlaying.characteristic}</span>
						{/if}
					</div>

					<div class="np-title-row">
						<span class="np-title display">{nowPlaying.name}</span>
						{#if nowPlaying.artist || nowPlaying.mapper}
							<span class="np-sub">
								{#if nowPlaying.artist}{nowPlaying.artist}{/if}
								{#if nowPlaying.artist && nowPlaying.mapper} · {/if}
								{#if nowPlaying.mapper}Mapped by {nowPlaying.mapper}{/if}
							</span>
						{/if}
					</div>

					<div class="np-progress-row">
						<div class="np-bar-track">
							<div class="np-bar-fill" style:width="{nowPlaying.progressPercent}%"></div>
						</div>
						<span class="np-time tabular">
							{formatDuration(nowPlaying.currentSeconds)} / {formatDuration(nowPlaying.durationSeconds)}
						</span>
					</div>
				</div>
			{:else}
				<div class="np-idle">
					<div class="np-idle-head">
						<span class="np-pool-name display">{overlay.poolName}</span>
						<span class="np-pool-count tabular">
							{queue.length > 0 ? `${queue.length} maps queued` : `${overlay.maps.length} maps in pool`}
						</span>
					</div>
					<span class="np-idle-sub">
						{queue.length > 0
							? 'Syncing lightshow preview and audio stream...'
							: 'Waiting for lightshow queue selection'}
					</span>
				</div>
			{/if}
		</div>

		{#if showCasters}
			<div class="casters-zone">
				<CastersDock
					settings={overlay.casters}
					live={castersLive}
					scene="waiting"
					variant="compact"
				/>
			</div>
		{/if}
	</footer>
</section>

<style>
	.waiting-proto-scene {
		width: 1920px;
		height: 1080px;
		background: var(--bg-ground);
		color: var(--ink-primary);
		display: grid;
		grid-template-rows: 112px 1fr 128px;
		position: relative;
		overflow: hidden;
	}

	/* === MAIN STAGE: LEFT MATCHUP RAIL + CENTER/RIGHT CHROVIEWER === */
	.stage-grid {
		min-height: 0;
		display: grid;
		grid-template-columns: 440px 1fr;
		position: relative;
		z-index: 4;
	}

	.matchup-rail {
		background: var(--bg-ground);
		border-right: 2px solid var(--line-strong);
		display: grid;
		grid-template-rows: 1fr auto 1fr;
		padding: 20px 26px;
		gap: 14px;
		min-height: 0;
	}

	.player-card {
		position: relative;
		background: var(--bg-plate);
		border: 1.5px solid var(--line-mid);
		padding: 20px 22px 20px 26px;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 16px;
		min-height: 0;
	}

	.player-accent {
		position: absolute;
		top: -1px;
		bottom: -1px;
		left: -1px;
		width: 6px;
	}

	.p1-accent {
		background: var(--accent-p1);
	}

	.p2-accent {
		background: var(--accent-p2);
	}

	.player-head {
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: 15px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	.side-dot {
		width: 11px;
		height: 11px;
		display: inline-block;
		flex-shrink: 0;
	}

	.p1-dot {
		background: var(--accent-p1);
	}

	.p2-dot {
		background: var(--accent-p2);
	}

	.seed-label {
		color: var(--ink-secondary);
	}

	.country-chip {
		margin-left: auto;
		padding: 2px 8px;
		border: 1.5px solid var(--line-bold);
		color: var(--ink-primary);
		font-size: 13px;
		font-weight: 700;
	}

	.player-body {
		display: flex;
		align-items: center;
		gap: 20px;
		min-width: 0;
	}

	.portrait-wrap {
		width: 118px;
		height: 118px;
		flex-shrink: 0;
		border: 2.5px solid var(--line-strong);
		background: var(--bg-elevated);
		position: relative;
	}

	.portrait-wrap img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.p1-portrait {
		box-shadow: -8px 8px 0 var(--accent-p1);
	}

	.p2-portrait {
		box-shadow: -8px 8px 0 var(--accent-p2);
	}

	.portrait-corner {
		position: absolute;
		bottom: -2.5px;
		right: -2.5px;
		width: 14px;
		height: 14px;
		background: var(--line-strong);
	}

	.player-meta {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.player-name {
		font-size: 28px;
		font-weight: 900;
		line-height: 1.1;
		letter-spacing: -0.02em;
		color: var(--ink-primary);
		display: -webkit-box;
		line-clamp: 2;
		-webkit-line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		word-break: break-word;
	}

	.pp-block {
		padding-top: 10px;
		border-top: 1.5px solid var(--line-subtle);
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.pp-val {
		font-size: 22px;
		font-weight: 700;
		color: var(--ink-primary);
		line-height: 1.05;
	}

	.pp-label {
		font-size: 13px;
		font-weight: 500;
		color: var(--ink-muted);
	}

	/* === VS DIVIDER === */
	.vs-divider {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.vs-rule {
		flex: 1;
		height: 2px;
		background: var(--line-mid);
	}

	.vs-seal {
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		border: 2px solid var(--line-strong);
		padding: 10px 18px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;
		box-shadow: 0 0 0 6px var(--bg-ground);
	}

	.vs-headline {
		font-size: 11px;
		font-weight: 700;
		color: var(--ink-on-invert);
		text-align: center;
		max-width: 190px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.vs-center-row {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.vs-stamp {
		font-size: 32px;
		font-weight: 900;
		line-height: 1;
		letter-spacing: -0.04em;
		color: var(--ink-on-invert);
	}

	.vs-frog-wrap {
		width: 34px;
		height: 30px;
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
	}

	.vs-frog-wrap :global(.vs-frog) {
		width: 34px;
		height: auto;
		display: block;
	}

	/* === CHROVIEWER STAGE === */
	.viewer-column {
		position: relative;
		min-width: 0;
		min-height: 0;
		background: #000000;
	}

	.zen-badge {
		position: absolute;
		top: 18px;
		left: 20px;
		z-index: 4;
		display: inline-flex;
		align-items: center;
		background: var(--bg-ground);
		border: 1.5px solid var(--line-strong);
		box-shadow: 5px 5px 0 rgba(0, 0, 0, 0.72);
		pointer-events: none;
	}

	.zen-pill {
		padding: 6px 12px;
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		font-size: 12px;
		font-weight: 900;
		letter-spacing: 0.02em;
	}

	.zen-meta {
		padding: 6px 12px;
		font-size: 12px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	/* === COMPACT BOTTOM DOCK (128px) === */
	.bottom-dock {
		position: relative;
		z-index: 5;
		border-top: 2px solid var(--line-strong);
		background: var(--bg-ground);
		display: grid;
		grid-template-columns: 440px 1fr;
		min-height: 0;
	}

	.bottom-dock.has-casters {
		grid-template-columns: 440px 1fr 440px;
	}

	.countdown-zone {
		padding: 16px 28px;
		border-right: 2px solid var(--line-strong);
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 6px;
		min-width: 0;
	}

	.countdown-meta {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.live-square {
		width: 10px;
		height: 10px;
		background: var(--ink-muted);
		flex-shrink: 0;
	}

	.live-square.running {
		background: var(--accent-p1);
	}

	.countdown-label {
		font-size: 14px;
		font-weight: 600;
		color: var(--ink-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.countdown-digits {
		font-size: 52px;
		font-weight: 900;
		line-height: 0.96;
		letter-spacing: -0.03em;
		color: var(--ink-primary);
	}

	.countdown-digits.has-hours {
		font-size: 40px;
	}

	.countdown-digits.is-long {
		font-size: 32px;
	}

	/* === NOW PLAYING STRIP === */
	.now-playing-strip {
		padding: 16px 32px;
		display: flex;
		align-items: center;
		gap: 20px;
		min-width: 0;
	}

	.np-cover {
		width: 84px;
		height: 84px;
		flex-shrink: 0;
		border: 2px solid var(--line-strong);
		background: var(--bg-elevated);
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
	}

	.np-cover img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.np-cover-fallback {
		font-size: 20px;
		font-weight: 900;
		color: var(--ink-muted);
	}

	.np-details {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.np-top-row {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}

	.np-kicker {
		font-size: 12px;
		font-weight: 700;
		color: var(--ink-secondary);
		margin-right: 4px;
	}

	.np-key {
		padding: 2px 7px;
		border: 1.5px solid var(--line-bold);
		color: var(--ink-primary);
		font-size: 11px;
		font-weight: 700;
	}

	.np-diff {
		padding: 2px 8px;
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		font-size: 11px;
		font-weight: 900;
	}

	.np-char {
		padding: 2px 7px;
		border: 1.5px solid var(--line-strong);
		color: var(--ink-primary);
		font-size: 11px;
		font-weight: 700;
	}

	.np-title-row {
		display: flex;
		align-items: baseline;
		gap: 12px;
		min-width: 0;
	}

	.np-title {
		font-size: 22px;
		font-weight: 700;
		color: var(--ink-primary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		min-width: 0;
	}

	.np-sub {
		font-size: 14px;
		font-weight: 500;
		color: var(--ink-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		flex-shrink: 1;
		min-width: 0;
	}

	.np-progress-row {
		display: flex;
		align-items: center;
		gap: 14px;
	}

	.np-bar-track {
		flex: 1;
		height: 4px;
		background: var(--line-subtle);
		overflow: hidden;
	}

	.np-bar-fill {
		height: 100%;
		background: var(--line-strong);
		transition: width 240ms linear;
	}

	.np-time {
		font-size: 13px;
		font-weight: 600;
		color: var(--ink-secondary);
		flex-shrink: 0;
	}

	.np-idle {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
	}

	.np-idle-head {
		display: flex;
		align-items: baseline;
		gap: 14px;
	}

	.np-pool-name {
		font-size: 20px;
		font-weight: 700;
		color: var(--ink-primary);
	}

	.np-pool-count {
		font-size: 13px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	.np-idle-sub {
		font-size: 14px;
		color: var(--ink-muted);
	}

	.casters-zone {
		padding: 0 24px;
		border-left: 2px solid var(--line-strong);
		display: flex;
		align-items: center;
		min-width: 0;
	}
</style>
