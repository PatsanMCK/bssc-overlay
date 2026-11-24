<script lang="ts">
	import type { OverlayState, PlayedMapResult } from '$lib/types';

	let { state: overlay }: { state: OverlayState } = $props();

	const winsNeeded = $derived(Math.ceil(overlay.bestOf / 2));
	const pips = $derived(Array.from({ length: winsNeeded }, (_, i) => i));

	const seriesWinner = $derived.by((): 'p1' | 'p2' | 'tie' => {
		if (overlay.p1.score > overlay.p2.score) return 'p1';
		if (overlay.p2.score > overlay.p1.score) return 'p2';
		return 'tie';
	});

	// Use recorded series history if present; otherwise fall back to current map result so preview is always informative
	const overviewMaps = $derived.by((): PlayedMapResult[] => {
		if (overlay.mapEnd.history.length > 0) {
			return overlay.mapEnd.history;
		}
		return [overlay.mapEnd.currentResult];
	});

	const aggregates = $derived.by(() => {
		const list = overviewMaps;
		if (list.length === 0) {
			return {
				p1AvgAcc: 0,
				p2AvgAcc: 0,
				p1TotalMisses: 0,
				p2TotalMisses: 0,
				p1Fcs: 0,
				p2Fcs: 0
			};
		}
		const p1AvgAcc = list.reduce((s, m) => s + m.p1.accuracy, 0) / list.length;
		const p2AvgAcc = list.reduce((s, m) => s + m.p2.accuracy, 0) / list.length;
		const p1TotalMisses = list.reduce((s, m) => s + m.p1.misses, 0);
		const p2TotalMisses = list.reduce((s, m) => s + m.p2.misses, 0);
		const p1Fcs = list.filter((m) => m.p1.fullCombo).length;
		const p2Fcs = list.filter((m) => m.p2.fullCombo).length;
		return { p1AvgAcc, p2AvgAcc, p1TotalMisses, p2TotalMisses, p1Fcs, p2Fcs };
	});

	const compactRows = $derived(overviewMaps.length >= 5);

	function pickedTag(item: PlayedMapResult): string {
		if (item.pickedBy === 'tb') return 'Tiebreaker';
		if (item.pickedBy === 'p1') return `${overlay.p1.name} Pick`;
		if (item.pickedBy === 'p2') return `${overlay.p2.name} Pick`;
		return 'Match Map';
	}
</script>

<section class="matchend-scene">
	<!-- Top Match Result Hero Banner -->
	<header class="match-hero anim-down">
		<!-- Left: Player 1 -->
		<div
			class="hero-player p1"
			class:winner={seriesWinner === 'p1'}
			class:runner-up={seriesWinner === 'p2'}
		>
			<div class="hero-edge p1-edge"></div>
			<div class="hero-avatar">
				<img src={overlay.p1.avatarUrl} alt={overlay.p1.name} />
			</div>
			<div class="hero-info">
				<div class="hero-status-row">
					{#if seriesWinner === 'p1'}
						<span class="champion-badge display">Match Winner</span>
					{:else if seriesWinner === 'p2'}
						<span class="runner-badge">Finalist</span>
					{:else}
						<span class="runner-badge">Seed #{overlay.p1.seed}</span>
					{/if}
					<span class="country-chip">{overlay.p1.country}</span>
				</div>
				<h1 class="hero-name display">{overlay.p1.name}</h1>
				<div class="hero-meta tabular">
					<span>#{overlay.p1.globalRank} Global</span>
					<span class="sep">/</span>
					<span>{Math.round(overlay.p1.pp).toLocaleString()} pp</span>
				</div>
			</div>
			<div class="hero-pips">
				{#each pips as idx}
					<span class="pip p1-pip" class:filled={idx < overlay.p1.score}></span>
				{/each}
			</div>
		</div>

		<!-- Center: Inverted Final Score Plate -->
		<div class="score-center">
			<div class="center-brand">
				<img src="/saba-mark-black.png" alt="BSSC" />
				<span class="display">{overlay.tournamentShort}</span>
				<span class="round-chip">{overlay.roundName}</span>
				<span class="bo-chip tabular">Bo{overlay.bestOf}</span>
			</div>
			<div class="final-score display tabular">
				<span class:win-digit={seriesWinner === 'p1'}>{overlay.p1.score}</span>
				<span class="score-dash">—</span>
				<span class:win-digit={seriesWinner === 'p2'}>{overlay.p2.score}</span>
			</div>
			<div class="center-sub display">Match Overview</div>
		</div>

		<!-- Right: Player 2 -->
		<div
			class="hero-player p2"
			class:winner={seriesWinner === 'p2'}
			class:runner-up={seriesWinner === 'p1'}
		>
			<div class="hero-pips">
				{#each pips as idx}
					<span class="pip p2-pip" class:filled={winsNeeded - 1 - idx < overlay.p2.score}></span>
				{/each}
			</div>
			<div class="hero-info right">
				<div class="hero-status-row right">
					<span class="country-chip">{overlay.p2.country}</span>
					{#if seriesWinner === 'p2'}
						<span class="champion-badge display">Match Winner</span>
					{:else if seriesWinner === 'p1'}
						<span class="runner-badge">Finalist</span>
					{:else}
						<span class="runner-badge">Seed #{overlay.p2.seed}</span>
					{/if}
				</div>
				<h1 class="hero-name display right">{overlay.p2.name}</h1>
				<div class="hero-meta tabular right">
					<span>{Math.round(overlay.p2.pp).toLocaleString()} pp</span>
					<span class="sep">/</span>
					<span>#{overlay.p2.globalRank} Global</span>
				</div>
			</div>
			<div class="hero-avatar">
				<img src={overlay.p2.avatarUrl} alt={overlay.p2.name} />
			</div>
			<div class="hero-edge p2-edge"></div>
		</div>
	</header>

	<!-- Main Map-by-Map Overview List -->
	<main class="overview-body" class:compact={compactRows}>
		<div class="overview-columns-head">
			<div class="col-label p1-col">{overlay.p1.name}</div>
			<div class="col-label center-col">Played Maps ({overviewMaps.length})</div>
			<div class="col-label p2-col">{overlay.p2.name}</div>
		</div>

		<div class="maps-table">
			{#each overviewMaps.slice(0, 7) as item, idx (`${item.mapId}-${idx}`)}
				{@const p1Won = item.winner === 'p1'}
				{@const p2Won = item.winner === 'p2'}
				<article
					class="overview-row anim-row"
					class:p1-won={p1Won}
					class:p2-won={p2Won}
					style="--stagger: {idx * 75}ms"
				>
					<!-- P1 Side -->
					<div class="row-player left" class:win={p1Won} class:loss={p2Won}>
						<div class="row-side-bar p1-bar"></div>
						<div class="row-stats tabular">
							<div class="row-acc-line">
								<span class="row-acc display">{item.p1.accuracy.toFixed(2)}%</span>
								{#if item.p1.fullCombo}
									<span class="fc-pill display">FC</span>
								{/if}
								{#if p1Won}
									<span class="win-tag display">WIN</span>
								{/if}
							</div>
							<div class="row-sub-stats">
								<span>{item.p1.score.toLocaleString()} pts</span>
								<span class="sep">/</span>
								<span>{item.p1.misses} {item.p1.misses === 1 ? 'miss' : 'misses'}</span>
							</div>
						</div>
					</div>

					<!-- Center Map Info -->
					<div class="row-map">
						{#if item.pickedBy === 'tb'}
							<div class="map-index display tabular">TB</div>
						{/if}
						<img src={item.coverUrl} alt={item.mapName} class="map-thumb" />
						<div class="map-meta">
							<div class="map-title display">{item.mapName}</div>
							<div class="map-sub">
								<span>{item.songAuthorName}</span>
								<span class="sep">/</span>
								<span>{item.levelAuthorName}</span>
							</div>
						</div>
						<div class="map-tags tabular">
							<div class="map-tags-top">
								<span class="diff-pill">{item.difficulty === 'ExpertPlus' ? 'Expert+' : item.difficulty}</span>
								{#if item.modifiers && item.modifiers.length > 0}
									<span class="mod-pill">{item.modifiers.join(' + ')}</span>
								{/if}
							</div>
							<span class="pick-pill">{pickedTag(item)}</span>
						</div>
					</div>

					<!-- P2 Side -->
					<div class="row-player right" class:win={p2Won} class:loss={p1Won}>
						<div class="row-stats right tabular">
							<div class="row-acc-line right">
								{#if p2Won}
									<span class="win-tag display">WIN</span>
								{/if}
								{#if item.p2.fullCombo}
									<span class="fc-pill display">FC</span>
								{/if}
								<span class="row-acc display">{item.p2.accuracy.toFixed(2)}%</span>
							</div>
							<div class="row-sub-stats right">
								<span>{item.p2.misses} {item.p2.misses === 1 ? 'miss' : 'misses'}</span>
								<span class="sep">/</span>
								<span>{item.p2.score.toLocaleString()} pts</span>
							</div>
						</div>
						<div class="row-side-bar p2-bar"></div>
					</div>
				</article>
			{/each}
		</div>
	</main>

	<!-- Bottom Series Aggregate Bar -->
	<footer class="summary-bar anim-up tabular">
		<div class="agg-group left">
			<div class="agg-item">
				<span class="agg-val display">{aggregates.p1AvgAcc.toFixed(2)}%</span>
				<span class="agg-lbl">Avg Accuracy</span>
			</div>
			<div class="agg-item">
				<span class="agg-val display">{aggregates.p1TotalMisses}</span>
				<span class="agg-lbl">Total Misses</span>
			</div>
			<div class="agg-item">
				<span class="agg-val display">{aggregates.p1Fcs}</span>
				<span class="agg-lbl">Full Combos</span>
			</div>
		</div>

		<div class="agg-center">
			<img src="/saba-mark-white.png" alt="BSSC" class="agg-mark" />
			<span class="display">{overlay.tournamentName}</span>
		</div>

		<div class="agg-group right">
			<div class="agg-item right">
				<span class="agg-val display">{aggregates.p2Fcs}</span>
				<span class="agg-lbl">Full Combos</span>
			</div>
			<div class="agg-item right">
				<span class="agg-val display">{aggregates.p2TotalMisses}</span>
				<span class="agg-lbl">Total Misses</span>
			</div>
			<div class="agg-item right">
				<span class="agg-val display">{aggregates.p2AvgAcc.toFixed(2)}%</span>
				<span class="agg-lbl">Avg Accuracy</span>
			</div>
		</div>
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
		background: #080808;
		transition: opacity 280ms var(--ease-snap);
	}

	.hero-player.p2 {
		padding: 0 0 0 34px;
		justify-content: flex-end;
	}

	.hero-player.winner {
		background: #101010;
	}

	.hero-player.runner-up {
		opacity: 0.6;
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
		background: #141414;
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

	.runner-badge {
		border: 1.5px solid rgba(255, 255, 255, 0.35);
		color: var(--ink-secondary);
		font-size: 13px;
		font-weight: 600;
		padding: 4px 10px;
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
		gap: 8px;
		flex-shrink: 0;
	}

	.pip {
		width: 16px;
		height: 30px;
		border: 2px solid rgba(255, 255, 255, 0.42);
	}

	.pip.p1-pip.filled {
		background: #ffffff;
		border-color: #ffffff;
		box-shadow: inset 0 -5px 0 var(--accent-p1);
	}

	.pip.p2-pip.filled {
		background: #ffffff;
		border-color: #ffffff;
		box-shadow: inset 0 -5px 0 var(--accent-p2);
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
		letter-spacing: 0.08em;
		text-transform: uppercase;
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

	.overview-columns-head {
		display: grid;
		grid-template-columns: 1fr 760px 1fr;
		padding: 0 18px;
		font-size: 14px;
		font-weight: 700;
		color: var(--ink-muted);
	}

	.center-col {
		text-align: center;
	}

	.p2-col {
		text-align: right;
	}

	.maps-table {
		flex: 1;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 12px;
	}

	.overview-row {
		display: grid;
		grid-template-columns: 1fr 760px 1fr;
		align-items: stretch;
		height: 112px;
		background: #0b0b0b;
		border: 1.5px solid rgba(255, 255, 255, 0.24);
		overflow: hidden;
	}

	.overview-body.compact .overview-row {
		height: 88px;
	}

	.row-player {
		display: flex;
		align-items: center;
		gap: 18px;
		background: #0a0a0a;
	}

	.row-player.right {
		justify-content: flex-end;
	}

	.row-player.win {
		background: #141414;
	}

	.row-player.loss {
		opacity: 0.56;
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
		background: #060606;
		min-width: 0;
	}

	.map-index {
		width: 44px;
		height: 44px;
		background: #ffffff;
		color: #000000;
		font-size: 15px;
		font-weight: 900;
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}

	.map-thumb {
		width: 72px;
		height: 72px;
		object-fit: cover;
		border: 1.5px solid rgba(255, 255, 255, 0.45);
		flex-shrink: 0;
	}

	.overview-body.compact .map-thumb {
		width: 60px;
		height: 60px;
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
		font-weight: 900;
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
		grid-template-columns: 1fr auto 1fr;
		align-items: center;
		background: #000000;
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

	.agg-center {
		display: flex;
		align-items: center;
		gap: 14px;
		font-size: 16px;
		font-weight: 700;
		color: var(--ink-secondary);
	}

	.agg-mark {
		height: 34px;
		width: auto;
	}

	/* Animations */
	.anim-down {
		animation: slideDown 460ms var(--ease-snap) both;
	}

	.anim-row {
		animation: rowEnter 460ms var(--ease-snap) both;
		animation-delay: var(--stagger, 0ms);
	}

	.anim-up {
		animation: slideUp 480ms var(--ease-snap) 160ms both;
	}

	@keyframes slideDown {
		from {
			opacity: 0;
			transform: translateY(-20px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@keyframes rowEnter {
		from {
			opacity: 0;
			transform: translateY(16px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@keyframes slideUp {
		from {
			opacity: 0;
			transform: translateY(20px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.anim-down,
		.anim-row,
		.anim-up {
			animation: none;
		}
	}
</style>
