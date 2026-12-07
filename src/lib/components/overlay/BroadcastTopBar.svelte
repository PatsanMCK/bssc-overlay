<script lang="ts">
	import WinterCrystalIcon from './WinterCrystalIcon.svelte';

	interface Props {
		tournamentName: string;
		roundName: string;
		bestOf: number;
	}

	let { tournamentName, roundName, bestOf }: Props = $props();
</script>

<header class="top-bar">
	<div class="brand-lockup">
		<div class="logo-box">
			<img src="/saba-mark-black.png" alt="BSSC Logo" />
		</div>
		<div class="brand-text">
			<span class="brand-full display">{tournamentName}</span>
		</div>
	</div>

	<div class="top-right">
		<div class="winter-tag display">
			<WinterCrystalIcon size={16} />
			<span>WINTER</span>
		</div>
		<div class="round-pill">
			<span class="round-label display">{roundName}</span>
			<span class="round-bo display tabular">Bo{bestOf}</span>
		</div>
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

	.logo-box img {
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

	.top-right {
		display: flex;
		align-items: stretch;
		gap: 14px;
	}

	.winter-tag {
		display: none;
		align-items: center;
		gap: 9px;
		padding: 0 16px;
		border: 2px solid var(--winter-ice, #9cd6ff);
		background: var(--bg-plate);
		color: var(--winter-ice, #9cd6ff);
		font-size: 16px;
		font-weight: 700;
		letter-spacing: 0.08em;
	}

	:global(.stage-root[data-theme='winter']) .top-bar {
		box-shadow: 0 2px 0 var(--winter-ice-soft);
	}

	:global(.stage-root[data-theme='winter']) .winter-tag {
		display: inline-flex;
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
