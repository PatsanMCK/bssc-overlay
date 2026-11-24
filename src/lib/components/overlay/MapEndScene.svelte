<script lang="ts">
	import type { OverlayState } from '$lib/types';
	import MatchHeader from './MatchHeader.svelte';

	let { state: overlay }: { state: OverlayState } = $props();

	const res = $derived(overlay.mapEnd.currentResult);
	const isP1Winner = $derived(res.winner === 'p1');
	const isP2Winner = $derived(res.winner === 'p2');
	const accDiff = $derived(Math.abs(res.p1.accuracy - res.p2.accuracy));
	const scoreDiff = $derived(Math.abs(res.p1.score - res.p2.score));

	// Animated count-up values whenever revealSeq or numbers change
	let dispP1Acc = $state(0);
	let dispP2Acc = $state(0);
	let dispP1Score = $state(0);
	let dispP2Score = $state(0);

	$effect(() => {
		const targetP1Acc = res.p1.accuracy;
		const targetP2Acc = res.p2.accuracy;
		const targetP1Score = res.p1.score;
		const targetP2Score = res.p2.score;
		const _seq = overlay.mapEnd.revealSeq;

		let raf = 0;
		const start = performance.now();
		const duration = 760;

		const step = (now: number) => {
			const t = Math.min(1, (now - start) / duration);
			const ease = 1 - Math.pow(1 - t, 3);
			dispP1Acc = targetP1Acc * ease;
			dispP2Acc = targetP2Acc * ease;
			dispP1Score = Math.round(targetP1Score * ease);
			dispP2Score = Math.round(targetP2Score * ease);
			if (t < 1) {
				raf = requestAnimationFrame(step);
			}
		};

		raf = requestAnimationFrame(step);
		return () => cancelAnimationFrame(raf);
	});

	const pickedLabel = $derived.by(() => {
		if (res.pickedBy === 'tb') return 'Tiebreaker';
		if (res.pickedBy === 'p1') return `Picked by ${overlay.p1.name}`;
		if (res.pickedBy === 'p2') return `Picked by ${overlay.p2.name}`;
		return 'Match Map';
	});

	// Build bottom series map strip (played history + remaining picked maps)
	const stripEntries = $derived.by(() => {
		const hist = overlay.mapEnd.history;
		if (hist.length > 0) {
			return hist.map((item, idx) => ({
				key: `${item.mapId}-${idx}`,
				name: item.mapName,
				cover: item.coverUrl,
				winner: item.winner,
				p1Acc: item.p1.accuracy,
				p2Acc: item.p2.accuracy,
				isCurrent: item.mapId === res.mapId && idx === hist.length - 1
			}));
		}
		// Fallback to current result + any picked maps in pool
		const pickedMaps = overlay.maps
			.filter((m) => m.status === 'picked' || m.status === 'tiebreaker')
			.sort((a, b) => (a.pickOrder ?? 99) - (b.pickOrder ?? 99));

		if (pickedMaps.length > 0) {
			return pickedMaps.map((m) => ({
				key: m.id,
				name: m.songName,
				cover: m.coverUrl,
				winner: m.id === res.mapId ? res.winner : m.winner,
				p1Acc: m.id === res.mapId ? res.p1.accuracy : null,
				p2Acc: m.id === res.mapId ? res.p2.accuracy : null,
				isCurrent: m.id === res.mapId
			}));
		}

		return [
			{
				key: res.mapId,
				name: res.mapName,
				cover: res.coverUrl,
				winner: res.winner,
				p1Acc: res.p1.accuracy,
				p2Acc: res.p2.accuracy,
				isCurrent: true
			}
		];
	});
</script>

<section class="mapend-scene">
	<MatchHeader
		p1={overlay.p1}
		p2={overlay.p2}
		roundName={overlay.roundName}
		bestOf={overlay.bestOf}
		tournamentShort={overlay.tournamentShort}
		subtitle="Map Result"
	/>

	<!-- Map Banner -->
	<div class="map-banner anim-down">
		<div class="banner-cover">
			<img src={res.coverUrl} alt={res.mapName} />
		</div>
		<div class="banner-info">
			<div class="banner-tags">
				<span class="tag-invert">{res.difficulty === 'ExpertPlus' ? 'Expert+' : res.difficulty}</span>
				{#if res.modifiers && res.modifiers.length > 0}
					<span class="tag-mod tabular">{res.modifiers.join(' + ')}</span>
				{/if}
				<span class="tag-outline tabular">!bsr {res.key}</span>
				<span class="tag-pick">{pickedLabel}</span>
			</div>
			<h1 class="banner-title display">{res.mapName}</h1>
			<div class="banner-sub">
				<span>{res.songAuthorName}</span>
				<span class="sep">/</span>
				<span>Mapped by {res.levelAuthorName}</span>
			</div>
		</div>
		<div class="banner-mark">
			<img src="/saba-mark-white.png" alt="" />
		</div>
	</div>

	<!-- Head-to-Head Result Arena -->
	<main class="result-arena">
		<!-- P1 Result Card -->
		<article class="result-card p1 anim-left" class:winner={isP1Winner} class:loser={isP2Winner}>
			<div class="card-edge p1-edge"></div>
			<div class="card-content">
				<div class="result-head">
					<div class="player-id">
						<img src={overlay.p1.avatarUrl} alt={overlay.p1.name} class="res-avatar" />
						<div>
							<div class="res-name display">{overlay.p1.name}</div>
							<div class="res-sub tabular">#{overlay.p1.globalRank} Global · {overlay.p1.country}</div>
						</div>
					</div>
					{#if isP1Winner}
						<div class="winner-stamp display">Map Winner</div>
					{:else if res.winner === 'draw'}
						<div class="draw-stamp display">Draw</div>
					{/if}
				</div>

				<div class="acc-hero">
					<span class="acc-big display tabular">{dispP1Acc.toFixed(2)}%</span>
					{#if res.p1.accuracy !== res.p2.accuracy}
						<span class="delta-pill tabular" class:positive={res.p1.accuracy > res.p2.accuracy}>
							{res.p1.accuracy > res.p2.accuracy ? '+' : '-'}{accDiff.toFixed(2)}%
						</span>
					{/if}
				</div>

				<div class="breakdown-grid tabular">
					<div class="stat-cell">
						<span class="stat-val display">{dispP1Score.toLocaleString()}</span>
						<span class="stat-lbl">Score</span>
					</div>
					<div class="stat-cell">
						<span class="stat-val display">{res.p1.misses}</span>
						<span class="stat-lbl">{res.p1.misses === 1 ? 'Miss' : 'Misses'}</span>
					</div>
					<div class="stat-cell">
						<span class="stat-val display">{res.p1.badCuts}</span>
						<span class="stat-lbl">{res.p1.badCuts === 1 ? 'Bad Cut' : 'Bad Cuts'}</span>
					</div>
					<div class="stat-cell fc-cell">
						{#if res.p1.fullCombo}
							<span class="fc-badge display">FC</span>
						{:else}
							<span class="fc-muted">—</span>
						{/if}
						<span class="stat-lbl">Combo</span>
					</div>
				</div>
			</div>
		</article>

		<!-- Center Margin Column -->
		<div class="margin-col anim-fade">
			<div class="margin-box">
				<span class="margin-lbl">Margin</span>
				<span class="margin-acc display tabular">{accDiff.toFixed(2)}%</span>
				<span class="margin-score tabular">{scoreDiff.toLocaleString()} pts</span>
			</div>
		</div>

		<!-- P2 Result Card -->
		<article class="result-card p2 anim-right" class:winner={isP2Winner} class:loser={isP1Winner}>
			<div class="card-content">
				<div class="result-head right">
					{#if isP2Winner}
						<div class="winner-stamp display">Map Winner</div>
					{:else if res.winner === 'draw'}
						<div class="draw-stamp display">Draw</div>
					{/if}
					<div class="player-id right">
						<div class="right-text">
							<div class="res-name display">{overlay.p2.name}</div>
							<div class="res-sub tabular">{overlay.p2.country} · #{overlay.p2.globalRank} Global</div>
						</div>
						<img src={overlay.p2.avatarUrl} alt={overlay.p2.name} class="res-avatar" />
					</div>
				</div>

				<div class="acc-hero right">
					{#if res.p1.accuracy !== res.p2.accuracy}
						<span class="delta-pill tabular" class:positive={res.p2.accuracy > res.p1.accuracy}>
							{res.p2.accuracy > res.p1.accuracy ? '+' : '-'}{accDiff.toFixed(2)}%
						</span>
					{/if}
					<span class="acc-big display tabular">{dispP2Acc.toFixed(2)}%</span>
				</div>

				<div class="breakdown-grid tabular">
					<div class="stat-cell fc-cell">
						{#if res.p2.fullCombo}
							<span class="fc-badge display">FC</span>
						{:else}
							<span class="fc-muted">—</span>
						{/if}
						<span class="stat-lbl">Combo</span>
					</div>
					<div class="stat-cell">
						<span class="stat-val display">{res.p2.badCuts}</span>
						<span class="stat-lbl">{res.p2.badCuts === 1 ? 'Bad Cut' : 'Bad Cuts'}</span>
					</div>
					<div class="stat-cell">
						<span class="stat-val display">{res.p2.misses}</span>
						<span class="stat-lbl">{res.p2.misses === 1 ? 'Miss' : 'Misses'}</span>
					</div>
					<div class="stat-cell right-align">
						<span class="stat-val display">{dispP2Score.toLocaleString()}</span>
						<span class="stat-lbl">Score</span>
					</div>
				</div>
			</div>
			<div class="card-edge p2-edge"></div>
		</article>
	</main>

	<!-- Bottom Series Map Strip -->
	<footer class="series-strip anim-up">
		<div class="strip-label display">Series Log</div>
		<div class="strip-items">
			{#each stripEntries.slice(0, 5) as item (item.key)}
				<div
					class="strip-card"
					class:current={item.isCurrent}
					class:p1-win={item.winner === 'p1'}
					class:p2-win={item.winner === 'p2'}
				>
					<img src={item.cover} alt={item.name} class="strip-cover" />
					<div class="strip-info">
						<div class="strip-name">{item.name}</div>
						<div class="strip-score tabular">
							{#if item.p1Acc !== null && item.p2Acc !== null}
								<span>{item.p1Acc.toFixed(2)}%</span>
								<span class="sep">vs</span>
								<span>{item.p2Acc.toFixed(2)}%</span>
							{:else if item.winner === 'p1'}
								<span>Won by {overlay.p1.name}</span>
							{:else if item.winner === 'p2'}
								<span>Won by {overlay.p2.name}</span>
							{:else}
								<span>Upcoming</span>
							{/if}
						</div>
					</div>
				</div>
			{/each}
		</div>
	</footer>
</section>

<style>
	.mapend-scene {
		width: 1920px;
		height: 1080px;
		background: #000000;
		color: #ffffff;
		display: grid;
		grid-template-rows: 128px 170px 1fr 136px;
		overflow: hidden;
	}

	/* === MAP BANNER === */
	.map-banner {
		padding: 0 56px;
		border-bottom: 1.5px solid rgba(255, 255, 255, 0.25);
		display: grid;
		grid-template-columns: 124px 1fr 110px;
		align-items: center;
		gap: 28px;
		background: #080808;
	}

	.banner-cover {
		width: 124px;
		height: 124px;
		border: 2px solid #ffffff;
		overflow: hidden;
		background: #141414;
	}

	.banner-cover img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.banner-info {
		display: flex;
		flex-direction: column;
		gap: 8px;
		min-width: 0;
	}

	.banner-tags {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.tag-invert {
		background: #ffffff;
		color: #000000;
		font-size: 13px;
		font-weight: 700;
		padding: 3px 10px;
	}

	.tag-mod {
		border: 1.5px solid #ffffff;
		color: #ffffff;
		font-size: 13px;
		font-weight: 900;
		padding: 2px 9px;
	}

	.tag-outline {
		border: 1.5px solid rgba(255, 255, 255, 0.45);
		color: #ffffff;
		font-size: 13px;
		font-weight: 700;
		padding: 2px 9px;
	}

	.tag-pick {
		background: var(--accent-pick);
		color: #ffffff;
		font-size: 13px;
		font-weight: 700;
		padding: 3px 10px;
	}

	.banner-title {
		font-size: 36px;
		font-weight: 900;
		line-height: 1.1;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.banner-sub {
		font-size: 17px;
		color: var(--ink-secondary);
		display: flex;
		gap: 10px;
	}

	.sep {
		color: rgba(255, 255, 255, 0.3);
	}

	.banner-mark {
		display: flex;
		justify-content: flex-end;
	}

	.banner-mark img {
		width: 78px;
		height: auto;
		opacity: 0.22;
	}

	/* === RESULT ARENA === */
	.result-arena {
		padding: 36px 56px;
		display: grid;
		grid-template-columns: 1fr 196px 1fr;
		gap: 24px;
		align-items: stretch;
	}

	.result-card {
		display: flex;
		background: #0b0b0b;
		border: 2px solid rgba(255, 255, 255, 0.28);
		transition:
			opacity 300ms var(--ease-snap),
			border-color 300ms var(--ease-snap);
	}

	.result-card.winner {
		background: #111111;
		border: 3px solid #ffffff;
	}

	.result-card.loser {
		opacity: 0.62;
	}

	.card-edge {
		width: 12px;
		flex-shrink: 0;
	}

	.p1-edge {
		background: var(--accent-p1);
	}

	.p2-edge {
		background: var(--accent-p2);
	}

	.card-content {
		flex: 1;
		padding: 32px 36px;
		display: flex;
		flex-direction: column;
		justify-content: space-between;
	}

	.result-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
	}

	.result-head.right {
		justify-content: space-between;
	}

	.player-id {
		display: flex;
		align-items: center;
		gap: 16px;
	}

	.player-id.right {
		margin-left: auto;
	}

	.right-text {
		text-align: right;
	}

	.res-avatar {
		width: 72px;
		height: 72px;
		object-fit: cover;
		border: 2px solid #ffffff;
	}

	.res-name {
		font-size: 30px;
		font-weight: 700;
		line-height: 1.1;
	}

	.res-sub {
		margin-top: 4px;
		font-size: 15px;
		color: var(--ink-secondary);
	}

	.winner-stamp {
		background: #ffffff;
		color: #000000;
		font-size: 16px;
		font-weight: 900;
		padding: 10px 18px;
		letter-spacing: 0.04em;
		animation: stampIn 440ms var(--ease-slam) 220ms both;
	}

	.draw-stamp {
		border: 2px solid #ffffff;
		color: #ffffff;
		font-size: 15px;
		font-weight: 700;
		padding: 8px 16px;
	}

	.acc-hero {
		display: flex;
		align-items: baseline;
		gap: 18px;
		margin: 20px 0;
	}

	.acc-hero.right {
		justify-content: flex-end;
	}

	.acc-big {
		font-size: 86px;
		font-weight: 900;
		line-height: 1;
		letter-spacing: -0.03em;
	}

	.delta-pill {
		font-size: 20px;
		font-weight: 700;
		padding: 5px 12px;
		border: 1.5px solid rgba(255, 255, 255, 0.35);
		color: var(--ink-secondary);
	}

	.delta-pill.positive {
		background: var(--accent-pick);
		border-color: var(--accent-pick);
		color: #ffffff;
	}

	.breakdown-grid {
		display: grid;
		grid-template-columns: 1.4fr 0.8fr 0.8fr 0.7fr;
		gap: 16px;
		padding-top: 22px;
		border-top: 2px solid rgba(255, 255, 255, 0.18);
	}

	.result-card.p2 .breakdown-grid {
		grid-template-columns: 0.7fr 0.8fr 0.8fr 1.4fr;
	}

	.stat-cell {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.stat-cell.right-align {
		align-items: flex-end;
	}

	.stat-val {
		font-size: 28px;
		font-weight: 700;
		line-height: 1.1;
	}

	.stat-lbl {
		font-size: 14px;
		color: var(--ink-muted);
	}

	.fc-badge {
		display: inline-block;
		background: #ffffff;
		color: #000000;
		font-size: 16px;
		font-weight: 900;
		padding: 4px 10px;
		width: fit-content;
	}

	.fc-muted {
		font-size: 24px;
		color: rgba(255, 255, 255, 0.28);
		line-height: 1.1;
	}

	/* Margin Column */
	.margin-col {
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.margin-box {
		width: 100%;
		border: 2px solid rgba(255, 255, 255, 0.35);
		background: #000000;
		padding: 28px 16px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		text-align: center;
	}

	.margin-lbl {
		font-size: 14px;
		font-weight: 600;
		color: var(--ink-muted);
	}

	.margin-acc {
		font-size: 32px;
		font-weight: 900;
		color: #ffffff;
		line-height: 1;
	}

	.margin-score {
		font-size: 15px;
		font-weight: 600;
		color: var(--ink-secondary);
	}

	/* === SERIES STRIP === */
	.series-strip {
		border-top: 2px solid #ffffff;
		padding: 0 56px;
		display: flex;
		align-items: center;
		gap: 28px;
		background: #000000;
	}

	.strip-label {
		font-size: 16px;
		font-weight: 900;
		color: #000000;
		background: #ffffff;
		padding: 10px 18px;
		white-space: nowrap;
	}

	.strip-items {
		display: flex;
		gap: 16px;
		flex: 1;
		overflow: hidden;
	}

	.strip-card {
		flex: 1;
		max-width: 340px;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 14px;
		background: #0d0d0d;
		border: 1.5px solid rgba(255, 255, 255, 0.24);
		min-width: 0;
	}

	.strip-card.current {
		border-color: #ffffff;
		background: #161616;
	}

	.strip-card.p1-win {
		border-left: 5px solid var(--accent-p1);
	}

	.strip-card.p2-win {
		border-left: 5px solid var(--accent-p2);
	}

	.strip-cover {
		width: 56px;
		height: 56px;
		object-fit: cover;
		border: 1px solid rgba(255, 255, 255, 0.4);
		flex-shrink: 0;
	}

	.strip-info {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.strip-name {
		font-size: 15px;
		font-weight: 700;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.strip-score {
		font-size: 13px;
		color: var(--ink-secondary);
		display: flex;
		gap: 6px;
	}

	/* Animations */
	.anim-down {
		animation: slideDown 460ms var(--ease-snap) both;
	}
	.anim-left {
		animation: slideLeft 540ms var(--ease-snap) 80ms both;
	}
	.anim-right {
		animation: slideRight 540ms var(--ease-snap) 80ms both;
	}
	.anim-fade {
		animation: fadeIn 500ms var(--ease-snap) 160ms both;
	}
	.anim-up {
		animation: slideUp 500ms var(--ease-snap) 200ms both;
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
	@keyframes slideUp {
		from {
			opacity: 0;
			transform: translateY(24px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}
	@keyframes slideLeft {
		from {
			opacity: 0;
			transform: translateX(-36px);
		}
		to {
			opacity: 1;
			transform: translateX(0);
		}
	}
	@keyframes slideRight {
		from {
			opacity: 0;
			transform: translateX(36px);
		}
		to {
			opacity: 1;
			transform: translateX(0);
		}
	}
	@keyframes fadeIn {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}
	@keyframes stampIn {
		from {
			opacity: 0;
			transform: scale(1.18);
		}
		to {
			opacity: 1;
			transform: scale(1);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.anim-down,
		.anim-left,
		.anim-right,
		.anim-fade,
		.anim-up,
		.winner-stamp {
			animation: none;
		}
	}
</style>
