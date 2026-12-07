<script lang="ts">
	import type { PlayerInfo } from '$lib/types';
	import SabaMark from './SabaMark.svelte';
	import WinterCrystalIcon from './WinterCrystalIcon.svelte';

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

{#snippet playerSide(slot: 'p1' | 'p2', player: PlayerInfo)}
	{@const isRight = slot === 'p2'}
	{@const hasReplay = (player.replaysRemaining ?? 1) > 0}
	<div class="player-side" class:p2={isRight}>
		{#if !isRight}<div class="edge-bar p1-bar"></div>{/if}
		{#if isRight}
			<div class="score-block">
				<div class="score-num display tabular">{player.score}</div>
				<div class="score-stack p2-stack">
					<div class="pip-row" aria-label="{player.name} wins">
						{#each pips as idx}
							<span class="pip p2-pip" class:filled={winsNeeded - 1 - idx < player.score}>
								<img src="/saba-mark-white.png" alt="" class="pip-mark" />
							</span>
						{/each}
					</div>
					<div class="replay-mark" class:spent={!hasReplay} aria-label="{player.name} replay {hasReplay ? 'available' : 'used'}">
						<svg class="replay-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
							<path d="M4.5 11.5A7.5 7.5 0 1 1 6.7 17.5" stroke="currentColor" stroke-width="2.6" stroke-linecap="square" />
							<path d="M2 8.2L4.6 12.8L8.6 9.8" fill="currentColor" />
						</svg>
					</div>
				</div>
			</div>
		{:else}
			<div class="avatar-frame"><img src={player.avatarUrl} alt={player.name} /></div>
		{/if}
		<div class="player-meta" class:right={isRight}>
			<div class="name-row" class:right={isRight}>
				{#if isRight}<span class="country-tag">{player.country}</span>{/if}
				<span class="player-name display">{player.name}</span>
				{#if !isRight}<span class="country-tag">{player.country}</span>{/if}
			</div>
			<div class="stat-line tabular" class:right={isRight}><span>Seed #{player.seed}</span></div>
		</div>
		{#if isRight}
			<div class="avatar-frame"><img src={player.avatarUrl} alt={player.name} /></div>
			<div class="edge-bar p2-bar"></div>
		{:else}
			<div class="score-block">
				<div class="score-stack p1-stack">
					<div class="pip-row" aria-label="{player.name} wins">
						{#each pips as idx}
							<span class="pip p1-pip" class:filled={idx < player.score}>
								<img src="/saba-mark-white.png" alt="" class="pip-mark" />
							</span>
						{/each}
					</div>
					<div class="replay-mark" class:spent={!hasReplay} aria-label="{player.name} replay {hasReplay ? 'available' : 'used'}">
						<svg class="replay-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
							<path d="M4.5 11.5A7.5 7.5 0 1 1 6.7 17.5" stroke="currentColor" stroke-width="2.6" stroke-linecap="square" />
							<path d="M2 8.2L4.6 12.8L8.6 9.8" fill="currentColor" />
						</svg>
					</div>
				</div>
				<div class="score-num display tabular">{player.score}</div>
			</div>
		{/if}
	</div>
{/snippet}

<header class="match-header">
	{@render playerSide('p1', p1)}

	<!-- Center Tournament Plate -->
	<div class="center-plate">
		<div class="plate-top">
			<SabaMark class="plate-mark" alt="BSSC" />
			<span class="plate-short display">{tournamentShort}</span>
			<span class="plate-winter-mark" aria-hidden="true">
				<WinterCrystalIcon size={15} />
			</span>
		</div>
		<div class="plate-round">
			<span class="round-title display">{roundName}</span>
			<span class="bo-tag tabular">Bo{bestOf}</span>
		</div>
		{#if subtitle}
			<div class="plate-sub">{subtitle}</div>
		{/if}
	</div>

	{@render playerSide('p2', p2)}
</header>

<style>
	.match-header {
		width: 1920px;
		height: 128px;
		background: var(--bg-ground);
		border-bottom: 2px solid var(--line-strong);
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
		background: var(--bg-ground);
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
		background: var(--bg-elevated);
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

	.score-stack {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.score-stack.p1-stack {
		align-items: flex-end;
	}

	.score-stack.p2-stack {
		align-items: flex-start;
	}

	.pip-row {
		display: flex;
		align-items: flex-end;
		gap: 8px;
	}

	.pip {
		width: 26px;
		height: 30px;
		padding-bottom: 4px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border-bottom: 3px solid rgba(255, 255, 255, 0.18);
		transition:
			border-color 260ms var(--ease-snap),
			transform 260ms var(--ease-snap);
	}

	.pip-mark {
		width: 22px;
		height: 22px;
		object-fit: contain;
		display: block;
		opacity: 0.18;
		transition:
			opacity 260ms var(--ease-snap),
			transform 260ms var(--ease-snap);
	}

	.pip.filled .pip-mark {
		opacity: 1;
		transform: scale(1.06);
	}

	.replay-mark {
		width: 24px;
		height: 24px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		color: #ffffff;
		transition:
			color 240ms ease,
			opacity 240ms ease;
	}

	.replay-mark.spent {
		color: rgba(255, 255, 255, 0.24);
	}

	.replay-icon {
		width: 22px;
		height: 22px;
		display: block;
	}

	.pip.p1-pip.filled {
		border-bottom-color: var(--accent-p1);
	}

	.pip.p2-pip.filled {
		border-bottom-color: var(--accent-p2);
	}

	.center-plate {
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 4px;
		padding: 10px 20px;
		border-left: 2px solid var(--line-strong);
		border-right: 2px solid var(--line-strong);
	}

	.plate-top {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.plate-top :global(.plate-mark) {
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
		color: var(--ink-on-invert);
		letter-spacing: 0.02em;
	}

	.bo-tag {
		font-size: 13px;
		font-weight: 700;
		background: var(--bg-ground);
		color: var(--ink-primary);
		padding: 2px 8px;
	}

	.plate-sub {
		font-size: 12px;
		font-weight: 600;
		color: rgba(0, 0, 0, 0.68);
	}

	.plate-winter-mark {
		display: none;
		align-items: center;
		justify-content: center;
		color: var(--ink-on-invert);
	}

	:global(.stage-root[data-theme='winter']) .plate-winter-mark {
		display: inline-flex;
	}

	:global(.stage-root[data-theme='winter']) .center-plate {
		box-shadow: inset 0 -4px 0 var(--winter-ice);
	}
</style>
