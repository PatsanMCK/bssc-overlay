<script lang="ts">
	import SabaMark from './SabaMark.svelte';

	interface Props {
		tournamentName: string;
		roundName: string;
		bestOf: number;
		p1Name?: string;
		p2Name?: string;
	}

	let { tournamentName, roundName, bestOf, p1Name, p2Name }: Props = $props();
</script>

<header class="top-bar">
	<div class="brand-lockup">
		<div class="logo-box">
			<SabaMark alt="BSSC Logo" />
		</div>
		<div class="brand-text">
			<span class="brand-full display">{tournamentName}</span>
		</div>
	</div>

	{#if p1Name && p2Name}
		<div class="match-identity tabular">
			<span class="identity-side p1"><span class="identity-tick"></span><span class="identity-name">{p1Name}</span></span>
			<span class="identity-vs display">vs</span>
			<span class="identity-side p2"><span class="identity-name">{p2Name}</span><span class="identity-tick"></span></span>
		</div>
	{/if}

	<div class="round-pill">
		<span class="round-label display">{roundName}</span>
		<span class="round-bo display tabular">Bo{bestOf}</span>
	</div>
</header>

<style>
	.top-bar {
		position: relative;
		z-index: 5;
		height: 112px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 56px;
		border-bottom: 2px solid var(--line-strong);
		background: var(--bg-ground);
	}

	.brand-lockup {
		display: flex;
		align-items: center;
		gap: 22px;
	}

	.logo-box {
		width: 68px;
		height: 68px;
		background: var(--bg-invert);
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.logo-box :global(img) {
		width: 50px;
		height: auto;
		display: block;
	}

	.brand-text {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.brand-full {
		font-size: 28px;
		font-weight: 900;
		letter-spacing: 0.02em;
		line-height: 1.05;
		color: var(--ink-primary);
	}

	.match-identity {
		position: absolute;
		left: 50%;
		transform: translateX(-50%);
		max-width: 680px;
		display: flex;
		align-items: center;
		gap: 18px;
		padding: 0 18px;
		background: var(--bg-ground);
		font-size: 18px;
		font-weight: 700;
		color: var(--ink-secondary);
		overflow: hidden;
	}

	.identity-side {
		display: inline-flex;
		align-items: center;
		gap: 9px;
		min-width: 0;
		max-width: 280px;
	}

	.identity-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.identity-tick {
		width: 5px;
		height: 18px;
		display: inline-block;
		flex-shrink: 0;
	}

	.identity-side.p1 .identity-tick { background: var(--accent-p1); }
	.identity-side.p2 .identity-tick { background: var(--accent-p2); }

	.identity-vs {
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0.1em;
		color: var(--ink-muted);
	}

	.round-pill {
		display: flex;
		align-items: stretch;
		border: 2px solid var(--line-strong);
	}

	.round-label {
		padding: 12px 24px;
		font-size: 20px;
		font-weight: 700;
		background: var(--bg-ground);
		color: var(--ink-primary);
	}

	.round-bo {
		padding: 12px 22px;
		font-size: 20px;
		font-weight: 900;
		background: var(--bg-invert);
		color: var(--ink-on-invert);
	}

	:global(.stage-root[data-theme='winter']) .top-bar {
		box-shadow: 0 2px 0 var(--winter-ice-soft);
	}

	:global(.stage-root[data-theme='winter']) .logo-box {
		background: linear-gradient(
			135deg,
			var(--bg-invert) 0 36%,
			#d6ecff 36% 45%,
			var(--bg-invert) 45% 100%
		);
	}
</style>
