<script lang="ts">
	import { shouldShowCastersDock } from '$lib/casters';
	import { formatAcc, formatDifficulty, formatScore } from '$lib/format';
	import type {
		DiscordCastersLive,
		MapPlayerResult,
		OverlayState,
		PlayedMapResult,
		PlayerInfo
	} from '$lib/types';
	import CastersDock from './CastersDock.svelte';

	let { state: overlay, castersLive }: { state: OverlayState; castersLive?: DiscordCastersLive } =
		$props();

	const showCasters = $derived(shouldShowCastersDock(castersLive, overlay.casters, 'matchend'));

	const winsNeeded = $derived(Math.ceil(overlay.bestOf / 2));
	const pips = $derived(Array.from({ length: winsNeeded }, (_, i) => i));

	const seriesWinner = $derived.by((): 'p1' | 'p2' | 'tie' => {
		if (overlay.p1.score > overlay.p2.score) return 'p1';
		if (overlay.p2.score > overlay.p1.score) return 'p2';
		return 'tie';
	});

	const overviewMaps = $derived.by((): PlayedMapResult[] =>
		overlay.mapEnd.history.length > 0 ? overlay.mapEnd.history : [overlay.mapEnd.currentResult]
	);

	const aggregates = $derived.by(() => {
		const list = overviewMaps;
		let p1Acc = 0, p2Acc = 0, p1TotalMisses = 0, p2TotalMisses = 0, p1Fcs = 0, p2Fcs = 0;
		for (const m of list) {
			p1Acc += Number(m.p1.accuracy) || 0;
			p2Acc += Number(m.p2.accuracy) || 0;
			p1TotalMisses += Number(m.p1.misses) || 0;
			p2TotalMisses += Number(m.p2.misses) || 0;
			if (m.p1.fullCombo) p1Fcs += 1;
			if (m.p2.fullCombo) p2Fcs += 1;
		}
		const n = list.length || 1;
		return {
			p1: { avgAcc: list.length ? p1Acc / n : 0, misses: p1TotalMisses, fcs: p1Fcs },
			p2: { avgAcc: list.length ? p2Acc / n : 0, misses: p2TotalMisses, fcs: p2Fcs }
		};
	});

	const compactRows = $derived(overviewMaps.length >= 5);

	function pickedTag(item: PlayedMapResult): string {
		if (item.pickedBy === 'tb') return 'Tiebreaker';
		if (item.pickedBy === 'p1') return `${overlay.p1.name} Pick`;
		if (item.pickedBy === 'p2') return `${overlay.p2.name} Pick`;
		return 'Match Map';
	}
</script>

{#snippet heroPlayer(slot: 'p1' | 'p2', player: PlayerInfo)}
	{@const isRight = slot === 'p2'}
	{@const isWinner = seriesWinner === slot}
	{@const isRunnerUp = seriesWinner !== 'tie' && seriesWinner !== slot}
	<div class="hero-player" class:p2={isRight} class:winner={isWinner} class:runner-up={isRunnerUp}>
		{#if !isRight}
			<div class="hero-edge p1-edge"></div>
			<div class="hero-avatar"><img src={player.avatarUrl} alt={player.name} /></div>
		{:else}
			<div class="hero-pips">
				{#each pips as idx}<span class="pip p2-pip" class:filled={winsNeeded - 1 - idx < player.score}><img src="/saba-mark-white.png" alt="" class="pip-mark" /></span>{/each}
			</div>
		{/if}
		<div class="hero-info" class:right={isRight}>
			<div class="hero-status-row" class:right={isRight}>
				{#if isRight}<span class="country-chip">{player.country}</span>{/if}
				{#if isWinner}<span class="champion-badge display">Match Winner</span>{/if}
				{#if !isRight}<span class="country-chip">{player.country}</span>{/if}
			</div>
			<h1 class="hero-name display" class:right={isRight}>{player.name}</h1>
			<div class="hero-meta tabular" class:right={isRight}><span>Seed #{player.seed}</span></div>
		</div>
		{#if !isRight}
			<div class="hero-pips">
				{#each pips as idx}<span class="pip p1-pip" class:filled={idx < player.score}><img src="/saba-mark-white.png" alt="" class="pip-mark" /></span>{/each}
			</div>
		{:else}
			<div class="hero-avatar"><img src={player.avatarUrl} alt={player.name} /></div>
			<div class="hero-edge p2-edge"></div>
		{/if}
	</div>
{/snippet}

{#snippet rowPlayer(slot: 'p1' | 'p2', stats: MapPlayerResult, won: boolean, lost: boolean)}
	{@const isRight = slot === 'p2'}
	<div class="row-player" class:right={isRight} class:win={won} class:loss={lost}>
		{#if !isRight}<div class="row-side-bar p1-bar"></div>{/if}
		<div class="row-stats tabular" class:right={isRight}>
			<div class="row-acc-line" class:right={isRight}>
				{#if isRight && won}<span class="win-tag display">WIN</span>{/if}
				{#if isRight && stats.fullCombo}<span class="fc-pill display">FC</span>{/if}
				<span class="row-acc display">{formatAcc(stats.accuracy)}%</span>
				{#if !isRight && stats.fullCombo}<span class="fc-pill display">FC</span>{/if}
				{#if !isRight && won}<span class="win-tag display">WIN</span>{/if}
			</div>
			<div class="row-sub-stats" class:right={isRight}>
				{#if !isRight}
					<span>{formatScore(stats.score)} pts</span><span class="sep">/</span><span>{stats.misses} {stats.misses === 1 ? 'miss' : 'misses'}</span>
				{:else}
					<span>{stats.misses} {stats.misses === 1 ? 'miss' : 'misses'}</span><span class="sep">/</span><span>{formatScore(stats.score)} pts</span>
				{/if}
			</div>
		</div>
		{#if isRight}<div class="row-side-bar p2-bar"></div>{/if}
	</div>
{/snippet}

{#snippet aggGroup(agg: { avgAcc: number; misses: number; fcs: number }, isRight: boolean)}
	<div class="agg-group" class:right={isRight}>
		{#if !isRight}
			<div class="agg-item"><span class="agg-val display">{formatAcc(agg.avgAcc)}%</span><span class="agg-lbl">Avg Accuracy</span></div>
			<div class="agg-item"><span class="agg-val display">{agg.misses}</span><span class="agg-lbl">Total Misses</span></div>
			<div class="agg-item"><span class="agg-val display">{agg.fcs}</span><span class="agg-lbl">Full Combos</span></div>
		{:else}
			<div class="agg-item right"><span class="agg-val display">{agg.fcs}</span><span class="agg-lbl">Full Combos</span></div>
			<div class="agg-item right"><span class="agg-val display">{agg.misses}</span><span class="agg-lbl">Total Misses</span></div>
			<div class="agg-item right"><span class="agg-val display">{formatAcc(agg.avgAcc)}%</span><span class="agg-lbl">Avg Accuracy</span></div>
		{/if}
	</div>
{/snippet}

<section class="matchend-scene">
	<header class="match-hero">
		{@render heroPlayer('p1', overlay.p1)}
		<div class="score-center">
			<div class="center-brand">
				<img src="/saba-mark-black.png" alt="BSSC" />
				<span class="display">{overlay.tournamentShort}</span>
				<span class="round-chip">{overlay.roundName}</span>
				<span class="bo-chip tabular">Bo{overlay.bestOf}</span>
			</div>
			<div class="final-score display tabular">
				<span>{overlay.p1.score}</span>
				<span class="score-dash">—</span>
				<span>{overlay.p2.score}</span>
			</div>
			<div class="center-sub display">Match Overview</div>
		</div>
		{@render heroPlayer('p2', overlay.p2)}
	</header>

	<main class="overview-body" class:compact={compactRows}>
		<div class="overview-columns-head">Played Maps ({overviewMaps.length})</div>

		<div class="maps-table">
			{#each overviewMaps.slice(0, 7) as item, idx (`${item.mapId}-${idx}`)}
				{@const p1Won = item.winner === 'p1'}
				{@const p2Won = item.winner === 'p2'}
				<article class="overview-row">
					{@render rowPlayer('p1', item.p1, p1Won, p2Won)}
					<div class="row-map">
						<div class="map-index display tabular" class:is-tb={item.pickedBy === 'tb'}>
							{item.pickedBy === 'tb' ? 'TB' : `M${idx + 1}`}
						</div>
						<img src={item.coverUrl} alt={item.mapName} class="map-thumb" />
						<div class="map-meta">
							<div class="map-title display">{item.mapName}</div>
							<div class="map-sub">
								<span>{item.songAuthorName}</span><span class="sep">/</span><span>{item.levelAuthorName}</span>
							</div>
						</div>
						<div class="map-tags tabular">
							<div class="map-tags-top">
								<span class="diff-pill">{formatDifficulty(item.difficulty)}</span>
								{#if item.modifiers && item.modifiers.length > 0}
									<span class="mod-pill">{item.modifiers.join(' + ')}</span>
								{/if}
							</div>
							<span class="pick-pill">{pickedTag(item)}</span>
						</div>
					</div>
					{@render rowPlayer('p2', item.p2, p2Won, p1Won)}
				</article>
			{/each}
		</div>
	</main>

	<footer class="summary-bar tabular" class:has-casters={showCasters}>
		{@render aggGroup(aggregates.p1, false)}
		{#if showCasters}
			<div class="agg-casters-bay">
				<CastersDock settings={overlay.casters} live={castersLive} scene="matchend" variant="compact" />
			</div>
		{/if}
		{@render aggGroup(aggregates.p2, true)}
	</footer>
</section>

<style>
	.matchend-scene {
		width: 1920px;
		height: 1080px;
		background: #000000;
		color: #ffffff;
		display: grid;
		grid-template-rows: 236px 1fr 104px;
		overflow: hidden;
	}

	/* === TOP HERO === */
	.match-hero {
		display: grid;
		grid-template-columns: 1fr 410px 1fr;
		border-bottom: 2px solid #ffffff;
		background: #000000;
	}

	.hero-player {
		display: flex;
		align-items: center;
		gap: 24px;
		padding: 0 34px 0 0;
		background: var(--bg-plate);
		transition: background 280ms var(--ease-snap);
	}

	.hero-player.p2 {
		padding: 0 0 0 34px;
		justify-content: flex-end;
	}

	.hero-player.winner {
		background: var(--bg-elevated);
	}

	.hero-player.runner-up {
		background: var(--bg-ground);
	}

	.hero-player.runner-up .hero-edge {
		opacity: 0.4;
	}

	.hero-player.runner-up .hero-avatar {
		border-color: var(--line-mid);
	}

	.hero-player.runner-up .hero-name {
		color: var(--ink-secondary);
	}

	.hero-player.runner-up .hero-meta {
		color: var(--ink-muted);
	}

	.hero-edge {
		width: 12px;
		height: 100%;
		flex-shrink: 0;
	}

	.p1-edge {
		background: var(--accent-p1);
	}

	.p2-edge {
		background: var(--accent-p2);
	}

	.hero-avatar {
		width: 144px;
		height: 144px;
		border: 3px solid #ffffff;
		overflow: hidden;
		flex-shrink: 0;
		background: var(--bg-elevated);
	}

	.hero-player.winner .hero-avatar {
		border-width: 4px;
	}

	.hero-avatar img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.hero-info {
		display: flex;
		flex-direction: column;
		gap: 10px;
		flex: 1;
		min-width: 0;
	}

	.hero-info.right {
		align-items: flex-end;
	}

	.hero-status-row {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.hero-status-row.right {
		justify-content: flex-end;
	}

	.champion-badge {
		background: #ffffff;
		color: #000000;
		font-size: 13px;
		font-weight: 900;
		padding: 5px 12px;
		letter-spacing: 0.04em;
	}

	.country-chip {
		border: 1.5px solid rgba(255, 255, 255, 0.5);
		color: #ffffff;
		font-size: 13px;
		font-weight: 700;
		padding: 4px 8px;
	}

	.hero-name {
		font-size: 40px;
		font-weight: 900;
		line-height: 1.05;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.hero-name.right {
		text-align: right;
	}

	.hero-meta {
		font-size: 16px;
		color: var(--ink-secondary);
		display: flex;
		gap: 8px;
	}

	.hero-meta.right {
		justify-content: flex-end;
	}

	.hero-pips {
		display: flex;
		flex-direction: column;
		gap: 10px;
		flex-shrink: 0;
	}

	.pip {
		width: 30px;
		height: 32px;
		padding-bottom: 4px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border-bottom: 3px solid rgba(255, 255, 255, 0.18);
	}

	.pip-mark {
		width: 24px;
		height: 24px;
		object-fit: contain;
		display: block;
		opacity: 0.18;
	}

	.pip.filled .pip-mark {
		opacity: 1;
	}

	.pip.p1-pip.filled {
		border-bottom-color: var(--accent-p1);
	}

	.pip.p2-pip.filled {
		border-bottom-color: var(--accent-p2);
	}

	/* Center Score Plate */
	.score-center {
		background: #ffffff;
		color: #000000;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 10px;
		padding: 18px 24px;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #ffffff;
	}

	.center-brand {
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: 14px;
		font-weight: 900;
	}

	.center-brand img {
		height: 26px;
		width: auto;
	}

	.round-chip {
		font-size: 13px;
		font-weight: 700;
		padding: 2px 8px;
		border: 1.5px solid #000000;
	}

	.bo-chip {
		font-size: 12px;
		font-weight: 700;
		background: #000000;
		color: #ffffff;
		padding: 3px 8px;
	}

	.final-score {
		font-size: 92px;
		font-weight: 900;
		line-height: 0.95;
		display: flex;
		align-items: center;
		gap: 18px;
		letter-spacing: -0.04em;
	}

	.score-dash {
		font-size: 48px;
		opacity: 0.35;
	}

	.center-sub {
		font-size: 13px;
		font-weight: 700;
		letter-spacing: 0.02em;
		color: rgba(0, 0, 0, 0.7);
	}

	/* === OVERVIEW BODY === */
	.overview-body {
		padding: 24px 56px 26px;
		display: flex;
		flex-direction: column;
		gap: 14px;
		overflow: hidden;
	}

	.overview-body.compact {
		padding: 16px 56px 18px;
		gap: 10px;
	}

	.overview-columns-head {
		display: flex;
		justify-content: center;
		padding: 0 18px;
		font-size: 14px;
		font-weight: 700;
		color: var(--ink-muted);
	}

	.maps-table {
		flex: 1;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 12px;
	}

	.overview-body.compact .maps-table {
		gap: 8px;
	}

	.overview-row {
		display: grid;
		grid-template-columns: 1fr 760px 1fr;
		align-items: stretch;
		height: 112px;
		background: var(--bg-plate);
		border: 1.5px solid rgba(255, 255, 255, 0.24);
		overflow: hidden;
	}

	.overview-body.compact .overview-row {
		height: 78px;
	}

	.row-player {
		display: flex;
		align-items: center;
		gap: 18px;
		background: var(--bg-plate);
	}

	.row-player.right {
		justify-content: flex-end;
	}

	.row-player.win {
		background: var(--bg-elevated);
	}

	.row-player.loss {
		background: var(--bg-ground);
	}

	.row-player.loss .row-acc {
		color: var(--ink-secondary);
	}

	.row-player.loss .row-sub-stats {
		color: var(--ink-muted);
	}

	.row-side-bar {
		width: 8px;
		height: 100%;
		flex-shrink: 0;
		opacity: 0.35;
	}

	.row-player.win .row-side-bar {
		opacity: 1;
	}

	.p1-bar {
		background: var(--accent-p1);
	}

	.p2-bar {
		background: var(--accent-p2);
	}

	.row-stats {
		padding: 0 22px 0 4px;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.row-stats.right {
		padding: 0 4px 0 22px;
		align-items: flex-end;
	}

	.row-acc-line {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.row-acc-line.right {
		justify-content: flex-end;
	}

	.row-acc {
		font-size: 32px;
		font-weight: 900;
		line-height: 1;
	}

	.overview-body.compact .row-acc {
		font-size: 26px;
	}

	.fc-pill {
		background: #ffffff;
		color: #000000;
		font-size: 11px;
		font-weight: 900;
		padding: 3px 7px;
	}

	.win-tag {
		background: var(--accent-pick);
		color: #ffffff;
		font-size: 11px;
		font-weight: 900;
		padding: 3px 8px;
	}

	.row-sub-stats {
		font-size: 14px;
		color: var(--ink-secondary);
		display: flex;
		gap: 8px;
	}

	.row-sub-stats.right {
		justify-content: flex-end;
	}

	/* Center Map Cell */
	.row-map {
		display: flex;
		align-items: center;
		gap: 16px;
		padding: 0 20px;
		border-left: 1.5px solid rgba(255, 255, 255, 0.2);
		border-right: 1.5px solid rgba(255, 255, 255, 0.2);
		background: var(--bg-ground);
		min-width: 0;
	}

	.map-index {
		width: 44px;
		height: 44px;
		background: var(--bg-plate);
		color: var(--ink-secondary);
		border: 1.5px solid var(--line-mid);
		font-size: 14px;
		font-weight: 900;
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}

	.map-index.is-tb {
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		border-color: var(--bg-invert);
	}

	.overview-body.compact .map-index {
		width: 38px;
		height: 38px;
		font-size: 12.5px;
	}

	.map-thumb {
		width: 72px;
		height: 72px;
		object-fit: cover;
		border: 1.5px solid rgba(255, 255, 255, 0.45);
		flex-shrink: 0;
	}

	.overview-body.compact .map-thumb {
		width: 54px;
		height: 54px;
	}

	.map-meta {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.map-title {
		font-size: 19px;
		font-weight: 700;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.map-sub {
		font-size: 14px;
		color: var(--ink-secondary);
		display: flex;
		gap: 8px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.map-tags {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 6px;
		flex-shrink: 0;
	}

	.map-tags-top {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.mod-pill {
		border: 1.5px solid #ffffff;
		color: #ffffff;
		font-size: 12px;
		font-weight: 800;
		padding: 2px 7px;
	}

	.diff-pill {
		background: #ffffff;
		color: #000000;
		font-size: 12px;
		font-weight: 700;
		padding: 3px 9px;
	}

	.pick-pill {
		border: 1px solid rgba(255, 255, 255, 0.35);
		color: var(--ink-secondary);
		font-size: 12px;
		font-weight: 600;
		padding: 2px 8px;
	}

	.sep {
		color: rgba(255, 255, 255, 0.28);
	}

	/* === BOTTOM SUMMARY BAR === */
	.summary-bar {
		border-top: 2px solid #ffffff;
		padding: 0 56px;
		display: grid;
		grid-template-columns: 1fr 1fr;
		align-items: center;
		gap: 24px;
		background: #000000;
	}

	.summary-bar.has-casters {
		grid-template-columns: 1fr 400px 1fr;
	}

	.agg-casters-bay {
		width: 400px;
		display: flex;
		align-items: center;
	}

	.agg-group {
		display: flex;
		gap: 38px;
	}

	.agg-group.right {
		justify-content: flex-end;
	}

	.agg-item {
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.agg-item.right {
		align-items: flex-end;
	}

	.agg-val {
		font-size: 26px;
		font-weight: 900;
		line-height: 1;
	}

	.agg-lbl {
		font-size: 13px;
		color: var(--ink-muted);
	}
</style>
