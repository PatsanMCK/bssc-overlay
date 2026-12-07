<script lang="ts">
	let {
		size = 16,
		class: className = ''
	}: {
		size?: number;
		class?: string;
	} = $props();
</script>

<svg
	class={className}
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill="none"
	aria-hidden="true"
>
	{#each [0, 60, 120] as angle}
		<g transform="rotate({angle} 12 12)">
			<line
				x1="12"
				y1="2.5"
				x2="12"
				y2="21.5"
				stroke="currentColor"
				stroke-width="2.1"
				stroke-linecap="square"
			/>
			<polyline
				points="9.4,5.4 12,7.8 14.6,5.4"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="square"
				stroke-linejoin="miter"
			/>
			<polyline
				points="9.4,18.6 12,16.2 14.6,18.6"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="square"
				stroke-linejoin="miter"
			/>
		</g>
	{/each}
</svg>
