<script lang="ts">
	import type { PlayerSlot } from '$lib/types';
	import SabaMark from './SabaMark.svelte';

	let {
		slot,
		score,
		winsNeeded,
		playerName,
		layout = 'row',
		fillDirection = 'from-center',
		size = 'md'
	}: {
		slot: PlayerSlot;
		score: number;
		winsNeeded: number;
		playerName: string;
		layout?: 'row' | 'column';
		fillDirection?: 'ltr' | 'from-center';
		size?: 'sm' | 'md' | 'lg';
	} = $props();

	const pips = $derived(Array.from({ length: Math.max(1, winsNeeded) }, (_, i) => i));
</script>

<div
	class="score-pips layout-{layout} size-{size}"
	aria-label="{playerName} wins"
>
	{#each pips as idx (idx)}
		{@const isFilled =
			fillDirection === 'from-center' && slot === 'p2'
				? winsNeeded - 1 - idx < score
				: idx < score}
		<span class="pip {slot}-pip" class:filled={isFilled}>
			<SabaMark variant="light" class="pip-mark" />
		</span>
	{/each}
</div>

<style>
	.score-pips {
		display: flex;
		flex-shrink: 0;
	}

	.score-pips.layout-row {
		align-items: flex-end;
		gap: 8px;
	}

	.score-pips.layout-column {
		flex-direction: column;
		gap: 10px;
	}

	.score-pips.size-sm {
		gap: 6px;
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

	.size-sm .pip {
		width: 20px;
		height: 24px;
		padding-bottom: 3px;
		border-bottom-width: 2.5px;
	}

	.size-lg .pip {
		width: 30px;
		height: 32px;
	}

	.pip :global(.pip-mark) {
		width: 22px;
		height: 22px;
		object-fit: contain;
		display: block;
		opacity: 0.18;
		transition:
			opacity 260ms var(--ease-snap),
			transform 260ms var(--ease-snap);
	}

	.size-sm .pip :global(.pip-mark) {
		width: 17px;
		height: 17px;
	}

	.size-lg .pip :global(.pip-mark) {
		width: 24px;
		height: 24px;
	}

	.pip.filled :global(.pip-mark) {
		opacity: 1;
		transform: scale(1.06);
	}

	.pip.p1-pip.filled {
		border-bottom-color: var(--accent-p1);
	}

	.pip.p2-pip.filled {
		border-bottom-color: var(--accent-p2);
	}
</style>
