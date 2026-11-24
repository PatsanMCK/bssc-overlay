<script lang="ts">
	import type { PlayerInfo } from '$lib/types';

	let {
		p1,
		p2,
		roundName,
		bestOf,
		tournamentShort = 'BSSC',
		subtitle = ''
	}: {
		p1: PlayerInfo;
		p2: PlayerInfo;
		roundName: string;
		bestOf: number;
		tournamentShort?: string;
		subtitle?: string;
	} = $props();

	const winsNeeded = $derived(Math.ceil(bestOf / 2));
	const pips = $derived(Array.from({ length: winsNeeded }, (_, i) => i));
</script>

<header class="match-header">
	<!-- Player 1 (Left) -->
	<div class="player-side p1">
		<div class="edge-bar p1-bar"></div>
		<div class="avatar-frame">
			<img src={p1.avatarUrl} alt={p1.name} />
		</div>
		<div class="player-meta">
			<div class="name-row">
				<span class="player-name display">{p1.name}</span>
				<span class="country-tag">{p1.country}</span>
			</div>
			<div class="stat-line tabular">
				<span>#{p1.globalRank} Global</span>
				<span class="sep">/</span>
				<span>#{p1.countryRank} {p1.country}</span>
				<span class="sep">/</span>
				<span>{Math.round(p1.pp).toLocaleString()} pp</span>
			</div>
		</div>
		<div class="score-block">
			<div class="pip-row" aria-label="{p1.name} wins">
				{#each pips as idx}
					<span class="pip p1-pip" class:filled={idx < p1.score}></span>
				{/each}
			</div>
			<div class="score-num display tabular">{p1.score}</div>
		</div>
	</div>

	<!-- Center Tournament Plate -->
	<div class="center-plate">
		<div class="plate-top">
			<img class="plate-mark" src="/saba-mark-black.png" alt="BSSC" />
			<span class="plate-short display">{tournamentShort}</span>
		</div>
		<div class="plate-round">
			<span class="round-title display">{roundName}</span>
			<span class="bo-tag tabular">Bo{bestOf}</span>
		</div>
		{#if subtitle}
			<div class="plate-sub">{subtitle}</div>
		{/if}
	</div>

	<!-- Player 2 (Right) -->
	<div class="player-side p2">
		<div class="score-block right">
			<div class="score-num display tabular">{p2.score}</div>
			<div class="pip-row" aria-label="{p2.name} wins">
				{#each pips as idx}
					<span class="pip p2-pip" class:filled={winsNeeded - 1 - idx < p2.score}></span>
				{/each}
			</div>
		</div>
		<div class="player-meta right">
			<div class="name-row right">
				<span class="country-tag">{p2.country}</span>
				<span class="player-name display">{p2.name}</span>
			</div>
			<div class="stat-line tabular right">
				<span>{Math.round(p2.pp).toLocaleString()} pp</span>
				<span class="sep">/</span>
				<span>#{p2.countryRank} {p2.country}</span>
				<span class="sep">/</span>
				<span>#{p2.globalRank} Global</span>
			</div>
		</div>
		<div class="avatar-frame">
			<img src={p2.avatarUrl} alt={p2.name} />
		</div>
		<div class="edge-bar p2-bar"></div>
	</div>
</header>

<style>
	.match-header {
		width: 1920px;
		height: 128px;
		background: #000000;
		border-bottom: 2px solid #ffffff;
		display: grid;
		grid-template-columns: 1fr 340px 1fr;
		align-items: stretch;
		position: relative;
		z-index: 20;
	}

	.player-side {
		display: flex;
		align-items: center;
		gap: 20px;
		padding: 0 28px 0 0;
		position: relative;
		background: #000000;
	}

	.player-side.p2 {
		padding: 0 0 0 28px;
		justify-content: flex-end;
	}

	.edge-bar {
		width: 10px;
		height: 100%;
		flex-shrink: 0;
	}

	.p1-bar {
		background: var(--accent-p1);
	}

	.p2-bar {
		background: var(--accent-p2);
	}

	.avatar-frame {
		width: 82px;
		height: 82px;
		border: 2px solid #ffffff;
		overflow: hidden;
		flex-shrink: 0;
		background: #141414;
	}

	.avatar-frame img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.player-meta {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
		flex: 1;
	}

	.player-meta.right {
		align-items: flex-end;
		text-align: right;
	}

	.name-row {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.name-row.right {
		justify-content: flex-end;
	}

	.player-name {
		font-size: 32px;
		font-weight: 700;
		letter-spacing: -0.02em;
		color: #ffffff;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		line-height: 1.1;
	}

	.country-tag {
		font-size: 14px;
		font-weight: 700;
		padding: 3px 8px;
		border: 1.5px solid rgba(255, 255, 255, 0.5);
		color: #ffffff;
		line-height: 1;
	}

	.stat-line {
		font-size: 16px;
		font-weight: 500;
		color: var(--ink-secondary);
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.stat-line.right {
		justify-content: flex-end;
	}

	.sep {
		color: rgba(255, 255, 255, 0.25);
	}

	.score-block {
		display: flex;
		align-items: center;
		gap: 18px;
		flex-shrink: 0;
	}

	.score-num {
		font-size: 56px;
		font-weight: 900;
		line-height: 1;
		color: #ffffff;
		min-width: 48px;
		text-align: center;
	}

	.pip-row {
		display: flex;
		gap: 8px;
	}

	.pip {
		width: 14px;
		height: 36px;
		border: 2px solid rgba(255, 255, 255, 0.45);
		background: transparent;
		transition:
			background 280ms var(--ease-snap),
			border-color 280ms var(--ease-snap),
			transform 280ms var(--ease-snap);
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

	.center-plate {
		background: #ffffff;
		color: #000000;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 4px;
		padding: 10px 20px;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #ffffff;
	}

	.plate-top {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.plate-mark {
		height: 30px;
		width: auto;
		display: block;
	}

	.plate-short {
		font-size: 24px;
		font-weight: 900;
		letter-spacing: 0.04em;
		color: #000000;
		line-height: 1;
	}

	.plate-round {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-top: 2px;
	}

	.round-title {
		font-size: 14px;
		font-weight: 700;
		color: #000000;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.bo-tag {
		font-size: 13px;
		font-weight: 700;
		background: #000000;
		color: #ffffff;
		padding: 2px 8px;
	}

	.plate-sub {
		font-size: 12px;
		font-weight: 600;
		color: rgba(0, 0, 0, 0.68);
	}
</style>
