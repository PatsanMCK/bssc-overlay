<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		zIndex = 60,
		width = 980,
		exiting = false,
		extraClass = '',
		children
	}: {
		zIndex?: number;
		width?: number;
		exiting?: boolean;
		extraClass?: string;
		children: Snippet;
	} = $props();
</script>

<div class="ov-modal-backdrop {extraClass}" class:exiting style:z-index={zIndex} aria-hidden="true">
	<div class="ov-modal-card" style:width={`${width}px`}>
		{@render children()}
	</div>
</div>

<style>
	.ov-modal-backdrop {
		position: absolute;
		inset: 0;
		background: rgba(0, 0, 0, 0.82);
		display: flex;
		align-items: center;
		justify-content: center;
		pointer-events: none;
		animation: ovFadeIn 200ms var(--ease-snap) both;
	}

	.ov-modal-backdrop.exiting {
		animation: ovFadeOut 240ms var(--ease-snap) forwards;
	}

	.ov-modal-card {
		background: var(--bg-ground);
		border: 2px solid var(--line-strong);
		box-shadow: 14px 14px 0 #ffffff;
		position: relative;
		overflow: hidden;
	}

	:global(.stage-root[data-theme='winter']) .ov-modal-card {
		box-shadow: 14px 14px 0 var(--winter-ice);
	}
</style>
